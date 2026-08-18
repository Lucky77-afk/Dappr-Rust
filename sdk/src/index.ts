import { AnchorProvider, Program, web3, BN } from '@coral-xyz/anchor';
import { PublicKey, Connection, Keypair } from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddress,
} from '@solana/spl-token';
import { Dappr, IDL } from './dappr';
import { EscrowClient } from './escrow';

export * from './types';

// Re-export commonly used types
export { PublicKey, Connection, Keypair };

// Re-export escrow types
export * from './escrow';

// Program ID - should match the one in your program
export const DAPPR_PROGRAM_ID = new PublicKey('7FWuRh6sKxjzCatyhh2NguFdyF2X4CSiuU97RtCFJMrN');

// Token mint addresses (will be set after initialization)
let DAPPR_GOV_MINT: PublicKey | null = null;
let DAPPR_USD_MINT: PublicKey | null = null;

// Token metadata
const TOKEN_METADATA = {
  DAPPR_GOV: {
    name: 'DAPPR Governance Token',
    symbol: 'DAPPR_GOV',
    decimals: 9,
    uri: 'https://dappr-token-metadata.s3.amazonaws.com/dappr_gov.json',
  },
  DAPPR_USD: {
    name: 'DAPPR USD',
    symbol: 'DAPPR_USD',
    decimals: 6,
    uri: 'https://dappr-token-metadata.s3.amazonaws.com/dappr_usd.json',
  },
} as const;

type TokenType = keyof typeof TOKEN_METADATA;

export class DapprClient {
  public program: Program<Dappr>;
  public provider: AnchorProvider;
  public escrow: EscrowClient;

  constructor(provider: AnchorProvider, programId: PublicKey = DAPPR_PROGRAM_ID) {
    this.provider = provider;
    // `IDL` is typed as the general `Idl` shape (see dappr.ts) since that's
    // what the constructor wants at runtime; `Dappr` is a separately
    // hand-written literal type used only so `Program<Dappr>` can generate
    // typed `.rpc`/`.account` accessors. Both describe the same object, so
    // this cast is compile-time only.
    this.program = new Program<Dappr>(IDL as unknown as Dappr, programId, provider);
    this.escrow = new EscrowClient(this);
  }

  // Initialize the token mints. The mints are brand-new accounts (not PDAs),
  // so the caller must generate their keypairs and they must sign this tx.
  async initializeTokens(
    dapprGovMint: Keypair,
    dapprUsdMint: Keypair
  ): Promise<{
    dapprGovMint: PublicKey;
    dapprUsdMint: PublicKey;
  }> {
    // Derive the mint authority PDA
    const [mintAuthority] = await this.getMintAuthority();

    await this.program.rpc.initializeTokens({
      accounts: {
        payer: this.provider.wallet.publicKey,
        dapprGovMint: dapprGovMint.publicKey,
        dapprUsdMint: dapprUsdMint.publicKey,
        mintAuthority,
        systemProgram: web3.SystemProgram.programId,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        rent: web3.SYSVAR_RENT_PUBKEY,
      },
      signers: [dapprGovMint, dapprUsdMint],
    });

    DAPPR_GOV_MINT = dapprGovMint.publicKey;
    DAPPR_USD_MINT = dapprUsdMint.publicKey;

    return {
      dapprGovMint: dapprGovMint.publicKey,
      dapprUsdMint: dapprUsdMint.publicKey,
    };
  }

  // Mint tokens to a recipient. Builds the recipient's associated token
  // account as a pre-instruction in the same transaction if it doesn't
  // exist yet, so this works with browser wallet adapters (which only sign,
  // and never expose a raw secret key the way the old `Token` class needed).
  async mintTokens(
    mint: PublicKey,
    recipient: PublicKey,
    amount: number,
  ): Promise<string> {
    const recipientTokenAccount = await getAssociatedTokenAddress(mint, recipient, true);
    const preInstructions = (await this.provider.connection.getAccountInfo(recipientTokenAccount))
      ? []
      : [
          createAssociatedTokenAccountInstruction(
            this.provider.wallet.publicKey,
            recipientTokenAccount,
            recipient,
            mint
          ),
        ];

    const tx = await this.program.rpc.mintTokens(
      new BN(amount),
      {
        accounts: {
          mint,
          tokenAccount: recipientTokenAccount,
          authority: this.provider.wallet.publicKey,
          recipient,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: web3.SystemProgram.programId,
        },
        instructions: preInstructions,
      }
    );

    return tx;
  }

  // Burn tokens from the connected wallet's own token account
  async burnTokens(
    mint: PublicKey,
    amount: number,
  ): Promise<string> {
    const userTokenAccount = await getAssociatedTokenAddress(
      mint,
      this.provider.wallet.publicKey
    );

    const tx = await this.program.rpc.burnTokens(
      new BN(amount),
      {
        accounts: {
          mint,
          tokenAccount: userTokenAccount,
          authority: this.provider.wallet.publicKey,
          tokenProgram: TOKEN_PROGRAM_ID,
        },
      }
    );

    return tx;
  }

  // Helper to get the mint authority PDA
  private async getMintAuthority(): Promise<[PublicKey, number]> {
    return await PublicKey.findProgramAddress(
      [Buffer.from('mint_authority')],
      this.program.programId
    );
  }

  // Helper to get token info
  getTokenInfo(tokenType: TokenType) {
    return TOKEN_METADATA[tokenType];
  }

  // Helper to get token mint address
  getTokenMint(tokenType: TokenType): PublicKey {
    const mint = tokenType === 'DAPPR_GOV' ? DAPPR_GOV_MINT : DAPPR_USD_MINT;
    if (!mint) {
      throw new Error(`Token ${tokenType} not initialized`);
    }
    return mint;
  }
}

// Export the IDL for client-side usage
export { IDL as DapprIdl };

export default DapprClient;
