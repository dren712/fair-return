use anchor_lang::{prelude::*, system_program};

declare_id!("6hzgHExn2FFtiqBp1hPySXERyX6pi3vDbWjnJocwq2xu");

#[program]
pub mod fair_return {
    use super::*;

    pub fn record_agreement(
        ctx: Context<RecordAgreement>,
        original_signature: [u8; 64],
        principal_lamports: u64,
        basis: Basis,
        agreed_lamports: u64,
        original_usd_e8: u64,
        agreed_usd_e8: u64,
    ) -> Result<()> {
        let lender = ctx.accounts.lender.key();
        let borrower = ctx.accounts.borrower.key();
        require_keys_neq!(lender, borrower, AgreementError::SameParties);
        require!(
            original_signature != [0; 64],
            AgreementError::EmptySignature
        );
        require!(
            principal_lamports > 0 && agreed_lamports > 0,
            AgreementError::EmptyAmount
        );
        require!(
            original_usd_e8 > 0 && agreed_usd_e8 > 0,
            AgreementError::EmptyMark
        );
        require!(
            basis != Basis::SameSol || agreed_lamports == principal_lamports,
            AgreementError::SameSolMismatch
        );

        ctx.accounts.agreement.set_inner(Agreement {
            lender,
            borrower,
            original_signature,
            principal_lamports,
            basis,
            agreed_lamports,
            original_usd_e8,
            agreed_usd_e8,
            recorded_at: Clock::get()?.unix_timestamp,
            accepted_at: 0,
            settled_at: 0,
            status: AgreementStatus::Proposed,
            bump: ctx.bumps.agreement,
        });
        Ok(())
    }

    pub fn accept_agreement(ctx: Context<AcceptAgreement>) -> Result<()> {
        let agreement = &mut ctx.accounts.agreement;
        require!(
            agreement.status == AgreementStatus::Proposed,
            AgreementError::NotProposed
        );
        agreement.accepted_at = Clock::get()?.unix_timestamp;
        agreement.status = AgreementStatus::Accepted;
        Ok(())
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let agreement = &mut ctx.accounts.agreement;
        require!(
            agreement.status == AgreementStatus::Accepted,
            AgreementError::NotAccepted
        );
        system_program::transfer(
            CpiContext::new(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer {
                    from: ctx.accounts.borrower.to_account_info(),
                    to: ctx.accounts.lender.to_account_info(),
                },
            ),
            agreement.agreed_lamports,
        )?;
        agreement.settled_at = Clock::get()?.unix_timestamp;
        agreement.status = AgreementStatus::Settled;
        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(original_signature: [u8; 64])]
pub struct RecordAgreement<'info> {
    #[account(mut)]
    pub lender: Signer<'info>,
    pub borrower: SystemAccount<'info>,
    #[account(
        init,
        payer = lender,
        space = 8 + Agreement::INIT_SPACE,
        seeds = [
            b"agreement", lender.key().as_ref(), borrower.key().as_ref(),
            &original_signature[..32], &original_signature[32..],
        ],
        bump,
    )]
    pub agreement: Account<'info, Agreement>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AcceptAgreement<'info> {
    pub borrower: Signer<'info>,
    #[account(mut, has_one = borrower @ AgreementError::WrongBorrower)]
    pub agreement: Account<'info, Agreement>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub borrower: Signer<'info>,
    #[account(mut)]
    pub lender: SystemAccount<'info>,
    #[account(
        mut,
        has_one = borrower @ AgreementError::WrongBorrower,
        has_one = lender @ AgreementError::WrongLender,
    )]
    pub agreement: Account<'info, Agreement>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Agreement {
    pub lender: Pubkey,
    pub borrower: Pubkey,
    pub original_signature: [u8; 64],
    pub principal_lamports: u64,
    pub basis: Basis,
    pub agreed_lamports: u64,
    pub original_usd_e8: u64,
    pub agreed_usd_e8: u64,
    pub recorded_at: i64,
    pub accepted_at: i64,
    pub settled_at: i64,
    pub status: AgreementStatus,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum Basis {
    SameSol,
    SameUsd,
    Halfway,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum AgreementStatus {
    Proposed,
    Accepted,
    Settled,
}

#[error_code]
pub enum AgreementError {
    #[msg("The lender and borrower must be different wallets")]
    SameParties,
    #[msg("The original transfer signature must not be empty")]
    EmptySignature,
    #[msg("The principal and agreed repayment must both be positive")]
    EmptyAmount,
    #[msg("Both reference USD marks must be positive")]
    EmptyMark,
    #[msg("Same SOL must repay the original principal")]
    SameSolMismatch,
    #[msg("Only the recorded borrower can take this action")]
    WrongBorrower,
    #[msg("Repayment must go to the recorded lender")]
    WrongLender,
    #[msg("Only a proposed agreement can be accepted")]
    NotProposed,
    #[msg("Only an accepted agreement can be settled")]
    NotAccepted,
}
