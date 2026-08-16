import { Idl } from '@coral-xyz/anchor';

// This IDL is hand-authored to mirror programs/dappr/src/{lib,escrow,tokens}.rs
// field-for-field (instruction names, account order, isMut/isSigner, arg
// types, account layouts, events, and error codes).
//
// It exists because `anchor build` could not be run in this environment to
// generate the canonical IDL (Solana's platform-tools installer needs a
// privilege this sandbox doesn't have on Windows). Anchor discriminators are
// derived deterministically from instruction/account *names* (sha256-based
// sighash), not from IDL file identity, so a hand-authored IDL that matches
// the Rust program exactly is safe to use -- but it is NOT a substitute for
// the real thing. Before deploying, run `anchor build` (with Windows
// Developer Mode enabled, or as Administrator) and replace this file with
// the generated `target/idl/dappr.json` / `target/types/dappr.ts`.
//
// The runtime `IDL` value and the `Dappr` type below are two views of the
// same shape: `IDL` is loosely typed (`Idl`, mutable arrays) because that's
// what `Program`'s constructor wants at runtime; `Dappr` uses literal string
// types so `Program<Dappr>` can generate typed `.rpc.<name>`/`.account.<name>`
// accessors. Anchor 0.29's `Idl` type isn't `readonly`, so a `typeof`-derived
// type from an `as const` value can't satisfy it -- they have to be written
// out separately, matching Anchor's own 0.29-era codegen output.

export const IDL: Idl = {
  version: '0.1.0',
  name: 'dappr',
  instructions: [
    {
      name: 'initialize',
      accounts: [],
      args: [],
    },
    {
      name: 'initializeTokens',
      accounts: [
        { name: 'payer', isMut: true, isSigner: true },
        { name: 'dapprGovMint', isMut: true, isSigner: false },
        { name: 'dapprUsdMint', isMut: true, isSigner: false },
        { name: 'mintAuthority', isMut: false, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'associatedTokenProgram', isMut: false, isSigner: false },
        { name: 'rent', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'mintTokens',
      accounts: [
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'tokenAccount', isMut: true, isSigner: false },
        { name: 'recipient', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'associatedTokenProgram', isMut: false, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'amount', type: 'u64' }],
    },
    {
      name: 'burnTokens',
      accounts: [
        { name: 'authority', isMut: true, isSigner: true },
        { name: 'mint', isMut: true, isSigner: false },
        { name: 'tokenAccount', isMut: true, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'amount', type: 'u64' }],
    },
    {
      name: 'initializeEscrow',
      accounts: [
        { name: 'creator', isMut: true, isSigner: true },
        { name: 'recipient', isMut: false, isSigner: false },
        { name: 'tokenMint', isMut: false, isSigner: false },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'escrowTokenAccount', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'rent', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'bump', type: 'u8' },
        { name: 'milestonesCount', type: 'u8' },
      ],
    },
    {
      name: 'addMilestone',
      accounts: [
        { name: 'creator', isMut: true, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'milestone', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'milestoneIndex', type: 'u8' },
        { name: 'bump', type: 'u8' },
        { name: 'amount', type: 'u64' },
        { name: 'deadline', type: 'i64' },
      ],
    },
    {
      name: 'fundEscrow',
      accounts: [
        { name: 'funder', isMut: true, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'tokenMint', isMut: false, isSigner: false },
        { name: 'funderTokenAccount', isMut: true, isSigner: false },
        { name: 'escrowTokenAccount', isMut: true, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [{ name: 'amount', type: 'u64' }],
    },
    {
      name: 'completeMilestone',
      accounts: [
        { name: 'verifier', isMut: false, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'milestone', isMut: true, isSigner: false },
        { name: 'clock', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'releaseFunds',
      accounts: [
        { name: 'releaser', isMut: false, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'recipient', isMut: false, isSigner: false },
        { name: 'milestone', isMut: true, isSigner: false },
        { name: 'tokenMint', isMut: false, isSigner: false },
        { name: 'escrowTokenAccount', isMut: true, isSigner: false },
        { name: 'recipientTokenAccount', isMut: true, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
        { name: 'clock', isMut: false, isSigner: false },
      ],
      args: [],
    },
    {
      name: 'initiateEmergencyWithdrawal',
      accounts: [
        { name: 'requester', isMut: true, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'creator', isMut: false, isSigner: false },
        { name: 'multisig', isMut: true, isSigner: false },
        { name: 'systemProgram', isMut: false, isSigner: false },
      ],
      args: [
        { name: 'bump', type: 'u8' },
        { name: 'signers', type: { vec: 'publicKey' } },
      ],
    },
    {
      name: 'signEmergencyWithdrawal',
      accounts: [
        { name: 'signer', isMut: false, isSigner: true },
        { name: 'escrow', isMut: true, isSigner: false },
        { name: 'creator', isMut: true, isSigner: false },
        { name: 'multisig', isMut: true, isSigner: false },
        { name: 'escrowTokenAccount', isMut: true, isSigner: false },
        { name: 'creatorTokenAccount', isMut: true, isSigner: false },
        { name: 'tokenMint', isMut: false, isSigner: false },
        { name: 'tokenProgram', isMut: false, isSigner: false },
      ],
      args: [],
    },
  ],
  accounts: [
    {
      name: 'Escrow',
      type: {
        kind: 'struct',
        fields: [
          { name: 'creator', type: 'publicKey' },
          { name: 'recipient', type: 'publicKey' },
          { name: 'tokenMint', type: 'publicKey' },
          { name: 'totalAmount', type: 'u64' },
          { name: 'releasedAmount', type: 'u64' },
          { name: 'milestonesCount', type: 'u8' },
          { name: 'currentMilestone', type: 'u8' },
          { name: 'isActive', type: 'bool' },
          { name: 'createdAt', type: 'i64' },
          { name: 'bump', type: 'u8' },
        ],
      },
    },
    {
      name: 'Milestone',
      type: {
        kind: 'struct',
        fields: [
          { name: 'escrow', type: 'publicKey' },
          { name: 'index', type: 'u8' },
          { name: 'amount', type: 'u64' },
          { name: 'deadline', type: 'i64' },
          { name: 'completed', type: 'bool' },
          { name: 'verified', type: 'bool' },
          { name: 'verifiedAt', type: { option: 'i64' } },
          { name: 'verifiedBy', type: { option: 'publicKey' } },
          { name: 'bump', type: 'u8' },
        ],
      },
    },
    {
      name: 'Multisig',
      type: {
        kind: 'struct',
        fields: [
          { name: 'escrow', type: 'publicKey' },
          { name: 'signers', type: { vec: 'publicKey' } },
          { name: 'threshold', type: 'u8' },
          { name: 'signedBy', type: { vec: 'publicKey' } },
          { name: 'executed', type: 'bool' },
          { name: 'bump', type: 'u8' },
        ],
      },
    },
  ],
  types: [],
  events: [
    {
      name: 'EscrowCreated',
      fields: [
        { name: 'escrow', type: 'publicKey', index: false },
        { name: 'creator', type: 'publicKey', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'MilestoneCompleted',
      fields: [
        { name: 'escrow', type: 'publicKey', index: false },
        { name: 'milestone', type: 'publicKey', index: false },
        { name: 'milestoneIndex', type: 'u8', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
    {
      name: 'FundsReleased',
      fields: [
        { name: 'escrow', type: 'publicKey', index: false },
        { name: 'milestone', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
        { name: 'recipient', type: 'publicKey', index: false },
      ],
    },
    {
      name: 'EmergencyWithdrawalRequested',
      fields: [
        { name: 'escrow', type: 'publicKey', index: false },
        { name: 'requester', type: 'publicKey', index: false },
        { name: 'amount', type: 'u64', index: false },
      ],
    },
  ],
  errors: [
    { code: 6000, name: 'InvalidMilestoneIndex', msg: 'Invalid milestone index' },
    { code: 6001, name: 'MilestoneNotCompleted', msg: 'Milestone not completed' },
    { code: 6002, name: 'MilestoneAlreadyCompleted', msg: 'Milestone already completed' },
    { code: 6003, name: 'DeadlineNotReached', msg: 'Deadline not reached' },
    { code: 6004, name: 'InvalidSigner', msg: 'Invalid signer' },
    { code: 6005, name: 'InsufficientFunds', msg: 'Insufficient funds' },
    { code: 6006, name: 'EscrowNotActive', msg: 'Escrow not active' },
    { code: 6007, name: 'InvalidMilestoneState', msg: 'Invalid milestone state' },
    { code: 6008, name: 'InvalidMultisigThreshold', msg: 'Invalid multisig threshold' },
    { code: 6009, name: 'AlreadySigned', msg: 'Already signed' },
    { code: 6010, name: 'NotEnoughSignatures', msg: 'Not enough signatures' },
    { code: 6011, name: 'AlreadyExecuted', msg: 'Already executed' },
  ],
};

export type Dappr = {
  version: '0.1.0';
  name: 'dappr';
  instructions: [
    {
      name: 'initialize';
      accounts: [];
      args: [];
    },
    {
      name: 'initializeTokens';
      accounts: [
        { name: 'payer'; isMut: true; isSigner: true },
        { name: 'dapprGovMint'; isMut: true; isSigner: false },
        { name: 'dapprUsdMint'; isMut: true; isSigner: false },
        { name: 'mintAuthority'; isMut: false; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'associatedTokenProgram'; isMut: false; isSigner: false },
        { name: 'rent'; isMut: false; isSigner: false }
      ];
      args: [];
    },
    {
      name: 'mintTokens';
      accounts: [
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'tokenAccount'; isMut: true; isSigner: false },
        { name: 'recipient'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'associatedTokenProgram'; isMut: false; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false }
      ];
      args: [{ name: 'amount'; type: 'u64' }];
    },
    {
      name: 'burnTokens';
      accounts: [
        { name: 'authority'; isMut: true; isSigner: true },
        { name: 'mint'; isMut: true; isSigner: false },
        { name: 'tokenAccount'; isMut: true; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false }
      ];
      args: [{ name: 'amount'; type: 'u64' }];
    },
    {
      name: 'initializeEscrow';
      accounts: [
        { name: 'creator'; isMut: true; isSigner: true },
        { name: 'recipient'; isMut: false; isSigner: false },
        { name: 'tokenMint'; isMut: false; isSigner: false },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'escrowTokenAccount'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'rent'; isMut: false; isSigner: false }
      ];
      args: [{ name: 'bump'; type: 'u8' }, { name: 'milestonesCount'; type: 'u8' }];
    },
    {
      name: 'addMilestone';
      accounts: [
        { name: 'creator'; isMut: true; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'milestone'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false }
      ];
      args: [
        { name: 'milestoneIndex'; type: 'u8' },
        { name: 'bump'; type: 'u8' },
        { name: 'amount'; type: 'u64' },
        { name: 'deadline'; type: 'i64' }
      ];
    },
    {
      name: 'fundEscrow';
      accounts: [
        { name: 'funder'; isMut: true; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'tokenMint'; isMut: false; isSigner: false },
        { name: 'funderTokenAccount'; isMut: true; isSigner: false },
        { name: 'escrowTokenAccount'; isMut: true; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false }
      ];
      args: [{ name: 'amount'; type: 'u64' }];
    },
    {
      name: 'completeMilestone';
      accounts: [
        { name: 'verifier'; isMut: false; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'milestone'; isMut: true; isSigner: false },
        { name: 'clock'; isMut: false; isSigner: false }
      ];
      args: [];
    },
    {
      name: 'releaseFunds';
      accounts: [
        { name: 'releaser'; isMut: false; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'recipient'; isMut: false; isSigner: false },
        { name: 'milestone'; isMut: true; isSigner: false },
        { name: 'tokenMint'; isMut: false; isSigner: false },
        { name: 'escrowTokenAccount'; isMut: true; isSigner: false },
        { name: 'recipientTokenAccount'; isMut: true; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false },
        { name: 'clock'; isMut: false; isSigner: false }
      ];
      args: [];
    },
    {
      name: 'initiateEmergencyWithdrawal';
      accounts: [
        { name: 'requester'; isMut: true; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'creator'; isMut: false; isSigner: false },
        { name: 'multisig'; isMut: true; isSigner: false },
        { name: 'systemProgram'; isMut: false; isSigner: false }
      ];
      args: [{ name: 'bump'; type: 'u8' }, { name: 'signers'; type: { vec: 'publicKey' } }];
    },
    {
      name: 'signEmergencyWithdrawal';
      accounts: [
        { name: 'signer'; isMut: false; isSigner: true },
        { name: 'escrow'; isMut: true; isSigner: false },
        { name: 'creator'; isMut: true; isSigner: false },
        { name: 'multisig'; isMut: true; isSigner: false },
        { name: 'escrowTokenAccount'; isMut: true; isSigner: false },
        { name: 'creatorTokenAccount'; isMut: true; isSigner: false },
        { name: 'tokenMint'; isMut: false; isSigner: false },
        { name: 'tokenProgram'; isMut: false; isSigner: false }
      ];
      args: [];
    }
  ];
  accounts: [
    {
      name: 'Escrow';
      type: {
        kind: 'struct';
        fields: [
          { name: 'creator'; type: 'publicKey' },
          { name: 'recipient'; type: 'publicKey' },
          { name: 'tokenMint'; type: 'publicKey' },
          { name: 'totalAmount'; type: 'u64' },
          { name: 'releasedAmount'; type: 'u64' },
          { name: 'milestonesCount'; type: 'u8' },
          { name: 'currentMilestone'; type: 'u8' },
          { name: 'isActive'; type: 'bool' },
          { name: 'createdAt'; type: 'i64' },
          { name: 'bump'; type: 'u8' }
        ];
      };
    },
    {
      name: 'Milestone';
      type: {
        kind: 'struct';
        fields: [
          { name: 'escrow'; type: 'publicKey' },
          { name: 'index'; type: 'u8' },
          { name: 'amount'; type: 'u64' },
          { name: 'deadline'; type: 'i64' },
          { name: 'completed'; type: 'bool' },
          { name: 'verified'; type: 'bool' },
          { name: 'verifiedAt'; type: { option: 'i64' } },
          { name: 'verifiedBy'; type: { option: 'publicKey' } },
          { name: 'bump'; type: 'u8' }
        ];
      };
    },
    {
      name: 'Multisig';
      type: {
        kind: 'struct';
        fields: [
          { name: 'escrow'; type: 'publicKey' },
          { name: 'signers'; type: { vec: 'publicKey' } },
          { name: 'threshold'; type: 'u8' },
          { name: 'signedBy'; type: { vec: 'publicKey' } },
          { name: 'executed'; type: 'bool' },
          { name: 'bump'; type: 'u8' }
        ];
      };
    }
  ];
  types: [];
  events: [
    {
      name: 'EscrowCreated';
      fields: [
        { name: 'escrow'; type: 'publicKey'; index: false },
        { name: 'creator'; type: 'publicKey'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false }
      ];
    },
    {
      name: 'MilestoneCompleted';
      fields: [
        { name: 'escrow'; type: 'publicKey'; index: false },
        { name: 'milestone'; type: 'publicKey'; index: false },
        { name: 'milestoneIndex'; type: 'u8'; index: false },
        { name: 'amount'; type: 'u64'; index: false }
      ];
    },
    {
      name: 'FundsReleased';
      fields: [
        { name: 'escrow'; type: 'publicKey'; index: false },
        { name: 'milestone'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false },
        { name: 'recipient'; type: 'publicKey'; index: false }
      ];
    },
    {
      name: 'EmergencyWithdrawalRequested';
      fields: [
        { name: 'escrow'; type: 'publicKey'; index: false },
        { name: 'requester'; type: 'publicKey'; index: false },
        { name: 'amount'; type: 'u64'; index: false }
      ];
    }
  ];
  errors: [
    { code: 6000; name: 'InvalidMilestoneIndex'; msg: 'Invalid milestone index' },
    { code: 6001; name: 'MilestoneNotCompleted'; msg: 'Milestone not completed' },
    { code: 6002; name: 'MilestoneAlreadyCompleted'; msg: 'Milestone already completed' },
    { code: 6003; name: 'DeadlineNotReached'; msg: 'Deadline not reached' },
    { code: 6004; name: 'InvalidSigner'; msg: 'Invalid signer' },
    { code: 6005; name: 'InsufficientFunds'; msg: 'Insufficient funds' },
    { code: 6006; name: 'EscrowNotActive'; msg: 'Escrow not active' },
    { code: 6007; name: 'InvalidMilestoneState'; msg: 'Invalid milestone state' },
    { code: 6008; name: 'InvalidMultisigThreshold'; msg: 'Invalid multisig threshold' },
    { code: 6009; name: 'AlreadySigned'; msg: 'Already signed' },
    { code: 6010; name: 'NotEnoughSignatures'; msg: 'Not enough signatures' },
    { code: 6011; name: 'AlreadyExecuted'; msg: 'Already executed' }
  ];
};
