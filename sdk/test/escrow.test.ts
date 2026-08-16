import { assert } from 'chai';
import { Keypair, Connection, LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';
import {
  createAssociatedTokenAccount,
  createMint,
  getAccount,
  getAssociatedTokenAddress,
  mintTo,
} from '@solana/spl-token';
import { DapprClient } from '../src';
import { EscrowClient } from '../src/escrow';
import { AnchorProvider } from '@coral-xyz/anchor';
import * as anchor from '@coral-xyz/anchor';

// Test configuration
const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);

// Helper function to airdrop SOL to a wallet
const airdropSol = async (connection: Connection, wallet: Keypair, amount = 1) => {
  const airdropSig = await connection.requestAirdrop(
    wallet.publicKey,
    amount * LAMPORTS_PER_SOL
  );
  await connection.confirmTransaction(airdropSig);
};

describe('Escrow', () => {
  // Test accounts
  let creator: Keypair;
  let recipient: Keypair;
  let signer1: Keypair;
  let signer2: Keypair;
  let signer3: Keypair;
  let dapprClient: DapprClient;
  let escrowClient: EscrowClient;
  let tokenMint: PublicKey;
  let creatorTokenAccount: PublicKey;
  let recipientTokenAccount: PublicKey;
  let escrow: PublicKey;
  let milestone: PublicKey;
  let multisig: PublicKey;

  before(async () => {
    // Generate keypairs for test accounts
    creator = Keypair.generate();
    recipient = Keypair.generate();
    signer1 = Keypair.generate();
    signer2 = Keypair.generate();
    signer3 = Keypair.generate();

    // Airdrop SOL to creator for transaction fees
    await airdropSol(provider.connection, creator, 10);
    await airdropSol(provider.connection, recipient, 10);
    await airdropSol(provider.connection, signer1, 10);
    await airdropSol(provider.connection, signer2, 10);
    await airdropSol(provider.connection, signer3, 10);

    // Create a test token mint
    tokenMint = await createMint(
      provider.connection,
      creator,
      creator.publicKey,
      null,
      6 // DAPPR_USD has 6 decimals
    );

    // Create token accounts
    creatorTokenAccount = await createAssociatedTokenAccount(provider.connection, creator, tokenMint, creator.publicKey);
    recipientTokenAccount = await createAssociatedTokenAccount(provider.connection, creator, tokenMint, recipient.publicKey);

    // Mint some test tokens to the creator
    await mintTo(provider.connection, creator, tokenMint, creatorTokenAccount, creator, 1_000_000_000); // 1000 tokens with 6 decimals

    // Initialize Dappr client, using `creator` as the connected wallet so
    // escrow.creator on-chain actually matches the `creator` keypair used
    // for airdrops/token setup above.
    const creatorProvider = new AnchorProvider(provider.connection, new anchor.Wallet(creator), {});
    dapprClient = new DapprClient(creatorProvider);
    escrowClient = dapprClient.escrow;
  });

  describe('Escrow Lifecycle', () => {
    it('should initialize a new escrow', async () => {
      // Initialize escrow
      const { escrow: escrowPubkey, tx } = await escrowClient.initializeEscrow(
        recipient.publicKey,
        tokenMint,
        3 // 3 milestones
      );
      
      escrow = escrowPubkey;
      
      // Verify escrow account was created
      const escrowAccount = await escrowClient.getEscrow(escrow);
      
      assert.ok(escrowAccount.creator.equals(creator.publicKey), 'Creator should be set');
      assert.ok(escrowAccount.recipient.equals(recipient.publicKey), 'Recipient should be set');
      assert.equal(escrowAccount.milestonesCount, 3, 'Should have 3 milestones');
      assert.equal(escrowAccount.isActive, true, 'Escrow should be active');
      assert.equal(escrowAccount.totalAmount.toNumber(), 0, 'Initial total amount should be 0');
    });

    it('should add milestones to the escrow', async () => {
      // Add milestones
      const now = Math.floor(Date.now() / 1000);
      const oneWeek = 7 * 24 * 60 * 60; // 1 week in seconds
      
      // Add 3 milestones with increasing deadlines
      for (let i = 0; i < 3; i++) {
        const amount = (i + 1) * 100_000; // 0.1, 0.2, 0.3 tokens
        const deadline = now + (i + 1) * oneWeek; // 1, 2, 3 weeks from now
        
        const { milestone: milestonePubkey } = await escrowClient.addMilestone(
          escrow,
          i,
          amount,
          deadline
        );
        
        if (i === 0) milestone = milestonePubkey; // Save the first milestone for later tests
        
        // Verify milestone was created
        const milestoneAccount = await escrowClient.getMilestone(milestonePubkey);
        
        assert.equal(milestoneAccount.index, i, `Milestone ${i} index should match`);
        assert.equal(milestoneAccount.amount.toNumber(), amount, `Milestone ${i} amount should match`);
        assert.equal(milestoneAccount.deadline.toNumber(), deadline, `Milestone ${i} deadline should match`);
        assert.equal(milestoneAccount.completed, false, `Milestone ${i} should not be completed yet`);
        assert.equal(milestoneAccount.verified, false, `Milestone ${i} should not be verified yet`);
      }
    });

    it('should fund the escrow', async () => {
      // Get escrow token account
      const escrowTokenAccount = await getAssociatedTokenAddress(tokenMint, escrow, true);

      // Fund escrow with 0.6 tokens (100k + 200k + 300k = 600k lamports)
      const tx = await escrowClient.fundEscrow(
        escrow,
        tokenMint,
        600_000 // 0.6 tokens
      );

      // Verify escrow's committed total still matches the sum of milestones
      // (fund_escrow moves tokens but does not itself change total_amount;
      // total_amount is set by the milestone commitments in add_milestone)
      const escrowAccount = await escrowClient.getEscrow(escrow);
      assert.equal(escrowAccount.totalAmount.toNumber(), 600_000, 'Total amount should be 0.6 tokens');

      // Verify tokens were transferred to escrow
      const escrowTokenBalance = await getAccount(provider.connection, escrowTokenAccount);
      assert.equal(Number(escrowTokenBalance.amount), 600_000, 'Escrow should have 0.6 tokens');
    });

    it('should complete a milestone', async () => {
      // Complete the first milestone
      const tx = await escrowClient.completeMilestone(escrow, 0);
      
      // Verify milestone was marked as completed
      const [milestonePubkey] = await escrowClient.getMilestonePDA(escrow, 0);
      const milestoneAccount = await escrowClient.getMilestone(milestonePubkey);
      
      assert.equal(milestoneAccount.completed, true, 'Milestone should be completed');
      assert.equal(milestoneAccount.verified, true, 'Milestone should be verified');
      assert.ok(milestoneAccount.verifiedAt, 'Verified at should be set');
    });

    it('should release funds for a completed milestone', async () => {
      // Get token balances before release
      const initialRecipientBalance = Number(
        (await getAccount(provider.connection, recipientTokenAccount)).amount
      );

      // Release funds for the first milestone (100k = 0.1 tokens)
      const tx = await escrowClient.releaseFunds(
        escrow,
        0, // First milestone
        tokenMint,
        recipient.publicKey
      );

      // Verify recipient received the funds
      const finalRecipientBalance = Number(
        (await getAccount(provider.connection, recipientTokenAccount)).amount
      );
      assert.equal(
        finalRecipientBalance - initialRecipientBalance,
        100_000,
        'Recipient should have received 0.1 tokens'
      );
      
      // Verify released amount was updated in escrow, and the escrow has
      // advanced past this milestone (milestones release strictly in order,
      // so "paid" for milestone i is: i < escrow.currentMilestone)
      const escrowAccount = await escrowClient.getEscrow(escrow);
      assert.equal(escrowAccount.releasedAmount.toNumber(), 100_000, 'Released amount should be 0.1 tokens');
      assert.equal(escrowAccount.currentMilestone, 1, 'Escrow should have advanced to milestone 1');
    });

    it('should initiate emergency withdrawal', async () => {
      // Initiate emergency withdrawal with 2-of-3 multisig
      const signers = [signer1.publicKey, signer2.publicKey, signer3.publicKey];
      const { multisig: multisigPubkey } = await escrowClient.initiateEmergencyWithdrawal(
        escrow,
        creator.publicKey,
        signers
      );
      
      multisig = multisigPubkey;
      
      // Verify multisig was created
      const multisigAccount = await escrowClient.getMultisig(multisig);
      assert.ok(multisigAccount.escrow.equals(escrow), 'Escrow should match');
      assert.equal(multisigAccount.signers.length, 3, 'Should have 3 signers');
      assert.equal(multisigAccount.threshold, 2, 'Threshold should be 2');
      assert.deepEqual(
        multisigAccount.signers.map(s => s.toString()),
        signers.map(s => s.toString()),
        'Signers should match'
      );
      assert.equal(multisigAccount.signedBy.length, 1, 'Requester is recorded as the first signature');
      assert.equal(multisigAccount.executed, false, 'Should not be executed yet');
    });

    it('should sign emergency withdrawal', async () => {
      // Sign with the second signer, via its own provider/client -- Anchor's
      // `AnchorProvider.wallet` is read-only, so switching signers requires
      // a separate provider (wrapping the raw Keypair in `anchor.Wallet` to
      // get `signTransaction`/`signAllTransactions`), not mutating the
      // shared one.
      const signer2Provider = new AnchorProvider(provider.connection, new anchor.Wallet(signer2), {});
      const signer2Client = new DapprClient(signer2Provider);

      const tx = await signer2Client.escrow.signEmergencyWithdrawal(
        escrow,
        creator.publicKey,
        tokenMint
      );

      // Verify second signature was recorded and threshold reached
      const multisigAccount = await escrowClient.getMultisig(multisig);
      assert.equal(multisigAccount.signedBy.length, 2, 'Two signatures should be recorded');
      assert.isTrue(
        multisigAccount.signedBy.length >= multisigAccount.threshold,
        'Threshold should be reached'
      );
      assert.equal(multisigAccount.executed, true, 'Multisig should be executed');
    });
  });
});
