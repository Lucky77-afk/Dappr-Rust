import { PublicKey } from '@solana/web3.js';
import BN from 'bn.js';

export type TokenType = 'DAPPR_GOV' | 'DAPPR_USD';

export interface TokenInfo {
  name: string;
  symbol: string;
  decimals: number;
  uri: string;
  mint?: PublicKey;
}

export interface TokenAccountInfo {
  address: PublicKey;
  mint: PublicKey;
  owner: PublicKey;
  amount: number;
  decimals: number;
}

export interface InitializeTokensParams {
  dapprGovMint: PublicKey;
  dapprUsdMint: PublicKey;
}

export interface MintTokensParams {
  mint: PublicKey;
  recipient: PublicKey;
  amount: number;
}

export interface BurnTokensParams {
  mint: PublicKey;
  amount: number;
}
// Error types
export class DapprError extends Error {
  constructor(message: string, public readonly originalError?: Error) {
    super(message);
    this.name = 'DapprError';
    
    // Maintains proper stack trace for where our error was thrown
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, DapprError);
    }
  }
}

export class TokenAccountNotFoundError extends DapprError {
  constructor(mint: PublicKey, owner: PublicKey) {
    super(`Token account not found for mint ${mint.toString()} and owner ${owner.toString()}`);
    this.name = 'TokenAccountNotFoundError';
  }
}

export class InsufficientFundsError extends DapprError {
  constructor(public readonly balance: number, public readonly required: number) {
    super(`Insufficient funds. Required: ${required}, Available: ${balance}`);
    this.name = 'InsufficientFundsError';
  }
}

// Event types
export enum DapprEventType {
  TokensMinted = 'TokensMinted',
  TokensBurned = 'TokensBurned',
  TokensTransferred = 'TokensTransferred',
}

export interface TokensMintedEvent {
  type: DapprEventType.TokensMinted;
  mint: PublicKey;
  recipient: PublicKey;
  amount: number;
}

export interface TokensBurnedEvent {
  type: DapprEventType.TokensBurned;
  mint: PublicKey;
  authority: PublicKey;
  amount: number;
}

export type DapprEvent = TokensMintedEvent | TokensBurnedEvent;

// Type guards
export function isTokensMintedEvent(event: DapprEvent): event is TokensMintedEvent {
  return event.type === DapprEventType.TokensMinted;
}

export function isTokensBurnedEvent(event: DapprEvent): event is TokensBurnedEvent {
  return event.type === DapprEventType.TokensBurned;
}

// Escrow Types
//
// These mirror the on-chain account layouts in programs/dappr/src/escrow.rs
// exactly (field-for-field, Anchor-camelCased) -- there is no separate status
// enum on-chain, so status is derived client-side from isActive/completed/etc.

export interface Milestone {
  escrow: PublicKey;
  index: number;
  amount: BN;
  deadline: BN;
  completed: boolean;
  verified: boolean;
  verifiedAt: BN | null;
  verifiedBy: PublicKey | null;
  bump: number;
}

export interface Multisig {
  escrow: PublicKey;
  signers: PublicKey[];
  threshold: number;
  signedBy: PublicKey[];
  executed: boolean;
  bump: number;
}

export interface Escrow {
  creator: PublicKey;
  recipient: PublicKey;
  tokenMint: PublicKey;
  totalAmount: BN;
  releasedAmount: BN;
  milestonesCount: number;
  currentMilestone: number;
  isActive: boolean;
  createdAt: BN;
  bump: number;
}

// Escrow Events
//
// These mirror the #[event] structs actually emitted in escrow.rs. The
// program does not emit separate MilestoneAdded/EscrowFunded/
// EmergencyWithdrawalSigned/EmergencyWithdrawalExecuted events, so those
// are intentionally not modeled here.
export enum EscrowEventType {
  EscrowCreated = 'EscrowCreated',
  MilestoneCompleted = 'MilestoneCompleted',
  FundsReleased = 'FundsReleased',
  EmergencyWithdrawalRequested = 'EmergencyWithdrawalRequested',
}

export interface EscrowCreatedEvent {
  type: EscrowEventType.EscrowCreated;
  escrow: PublicKey;
  creator: PublicKey;
  recipient: PublicKey;
  amount: BN;
}

export interface MilestoneCompletedEvent {
  type: EscrowEventType.MilestoneCompleted;
  escrow: PublicKey;
  milestone: PublicKey;
  milestoneIndex: number;
  amount: BN;
}

export interface FundsReleasedEvent {
  type: EscrowEventType.FundsReleased;
  escrow: PublicKey;
  milestone: PublicKey;
  amount: BN;
  recipient: PublicKey;
}

export interface EmergencyWithdrawalRequestedEvent {
  type: EscrowEventType.EmergencyWithdrawalRequested;
  escrow: PublicKey;
  requester: PublicKey;
  amount: BN;
}

export type EscrowEvent =
  | EscrowCreatedEvent
  | MilestoneCompletedEvent
  | FundsReleasedEvent
  | EmergencyWithdrawalRequestedEvent;

// Escrow Error Types
export class EscrowError extends DapprError {
  constructor(message: string, public readonly originalError?: Error) {
    super(`EscrowError: ${message}`, originalError);
    this.name = 'EscrowError';
  }
}

export class EscrowNotFundedError extends EscrowError {
  constructor(publicKey: PublicKey) {
    super(`Escrow ${publicKey.toString()} is not funded`);
    this.name = 'EscrowNotFundedError';
  }
}

export class MilestoneNotCompletedError extends EscrowError {
  constructor(public escrow: PublicKey, public milestoneIndex: number) {
    super(`Milestone ${milestoneIndex} in escrow ${escrow.toString()} is not completed`);
    this.name = 'MilestoneNotCompletedError';
  }
}

export class DeadlineNotReachedError extends EscrowError {
  constructor(public deadline: BN) {
    super(`Deadline ${new Date(deadline.toNumber() * 1000).toISOString()} has not been reached`);
    this.name = 'DeadlineNotReachedError';
  }
}

export class InsufficientSignaturesError extends EscrowError {
  constructor(public current: number, public required: number) {
    super(`Insufficient signatures. Required: ${required}, Current: ${current}`);
    this.name = 'InsufficientSignaturesError';
  }
}

export class UnauthorizedSignerError extends EscrowError {
  constructor(public signer: PublicKey) {
    super(`Signer ${signer.toString()} is not authorized`);
    this.name = 'UnauthorizedSignerError';
  }
}

// Type guards for escrow events
export function isEscrowCreatedEvent(event: EscrowEvent): event is EscrowCreatedEvent {
  return event.type === EscrowEventType.EscrowCreated;
}

export function isMilestoneCompletedEvent(event: EscrowEvent): event is MilestoneCompletedEvent {
  return event.type === EscrowEventType.MilestoneCompleted;
}

export function isFundsReleasedEvent(event: EscrowEvent): event is FundsReleasedEvent {
  return event.type === EscrowEventType.FundsReleased;
}

export function isEmergencyWithdrawalRequestedEvent(event: EscrowEvent): event is EmergencyWithdrawalRequestedEvent {
  return event.type === EscrowEventType.EmergencyWithdrawalRequested;
}
