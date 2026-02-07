import { z } from "zod";

/**
 * ProofGate validation status enum
 */
export const ValidationStatus = {
  SAFE: "SAFE",
  BLOCKED: "BLOCKED",
  WARNING: "WARNING",
  PENDING: "PENDING",
} as const;

export type ValidationStatus = (typeof ValidationStatus)[keyof typeof ValidationStatus];

/**
 * Input schema for validating a transaction
 */
export const ValidateTransactionSchema = z
  .object({
    fromAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe("The sender wallet address"),
    toAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe("The recipient/contract address"),
    value: z
      .string()
      .optional()
      .describe("Transaction value in wei (optional for contract calls)"),
    data: z
      .string()
      .optional()
      .describe("Transaction calldata (optional)"),
    chainId: z
      .number()
      .positive()
      .describe("The chain ID of the network"),
    tokenAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .optional()
      .describe("Token contract address for ERC20 transfers (optional)"),
    tokenAmount: z
      .string()
      .optional()
      .describe("Token amount in base units (optional)"),
  })
  .strip()
  .describe("Transaction parameters to validate through ProofGate");

/**
 * Input schema for getting validation status by proof ID
 */
export const GetValidationStatusSchema = z
  .object({
    proofId: z
      .string()
      .uuid()
      .describe("The proof ID returned from a previous validation"),
  })
  .strip()
  .describe("Get the status of a previously submitted validation");

/**
 * Input schema for wrapped transfer with validation
 */
export const SafeTransferSchema = z
  .object({
    amount: z
      .string()
      .describe("The amount to transfer in whole units (e.g. 1.5 ETH or 100 USDC)"),
    destinationAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .describe("The destination address to send funds to"),
    tokenAddress: z
      .string()
      .regex(/^0x[a-fA-F0-9]{40}$/, "Invalid Ethereum address format")
      .optional()
      .describe("Token contract address for ERC20 transfers (omit for native ETH)"),
  })
  .strip()
  .describe("Transfer with ProofGate validation - blocks suspicious transactions");

/**
 * ProofGate API response type
 */
export interface ProofGateValidationResponse {
  proofId: string;
  status: ValidationStatus;
  riskScore: number;
  riskFactors: string[];
  timestamp: string;
  metadata?: {
    addressLabels?: Record<string, string>;
    contractInfo?: {
      verified: boolean;
      name?: string;
    };
    sanctions?: boolean;
    phishing?: boolean;
  };
}

/**
 * ProofGate configuration options
 */
export interface ProofGateConfig {
  /**
   * ProofGate API key
   */
  apiKey: string;

  /**
   * ProofGate API base URL (defaults to production)
   */
  baseUrl?: string;

  /**
   * Risk score threshold (0-100) above which transactions are blocked
   * Default: 70
   */
  blockThreshold?: number;

  /**
   * Risk score threshold (0-100) above which warnings are issued
   * Default: 40
   */
  warnThreshold?: number;

  /**
   * Whether to allow transactions in WARNING status
   * Default: true
   */
  allowWarnings?: boolean;

  /**
   * Request timeout in milliseconds
   * Default: 10000
   */
  timeout?: number;

  /**
   * Enable verbose logging
   * Default: false
   */
  verbose?: boolean;
}
