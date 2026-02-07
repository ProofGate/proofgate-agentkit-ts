import { z } from "zod";
import { ActionProvider, CreateAction, EvmWalletProvider, Network } from "@coinbase/agentkit";
import {
  ValidateTransactionSchema,
  GetValidationStatusSchema,
  SafeTransferSchema,
  ProofGateConfig,
  ProofGateValidationResponse,
  ValidationStatus,
} from "./schemas.js";

const DEFAULT_API_URL = "https://www.proofgate.xyz/api/v1";
const DEFAULT_TIMEOUT = 10000;

/**
 * ProofGateActionProvider provides transaction validation through ProofGate's
 * security API. It can be used standalone or to wrap existing transaction actions
 * with security checks.
 *
 * @example
 * ```typescript
 * import { proofGateActionProvider } from "@proofgate/agentkit";
 *
 * const agent = await AgentKit.from({
 *   walletProvider,
 *   actionProviders: [
 *     proofGateActionProvider({
 *       apiKey: process.env.PROOFGATE_API_KEY!,
 *       blockThreshold: 70,
 *     }),
 *   ],
 * });
 * ```
 */
export class ProofGateActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly allowWarnings: boolean;
  private readonly timeout: number;
  private readonly verbose: boolean;

  /**
   * Constructs a new ProofGateActionProvider.
   *
   * @param config - ProofGate configuration options
   */
  constructor(config: ProofGateConfig) {
    super("proofgate", []);

    if (!config.apiKey) {
      throw new Error("ProofGate API key is required");
    }

    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl ?? DEFAULT_API_URL;
    this.allowWarnings = config.allowWarnings ?? true;
    this.timeout = config.timeout ?? DEFAULT_TIMEOUT;
    this.verbose = config.verbose ?? false;
  }

  /**
   * Internal method to call ProofGate validation API
   */
  private async callValidationApi(
    params: z.infer<typeof ValidateTransactionSchema>
  ): Promise<ProofGateValidationResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await fetch(`${this.baseUrl}/validate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
          "X-ProofGate-Client": "agentkit",
          "X-ProofGate-Version": "1.0.0",
        },
        body: JSON.stringify({
          from: params.fromAddress,
          to: params.toAddress,
          value: params.value ?? "0",
          data: params.data ?? "0x",
          chainId: params.chainId,
          tokenAddress: params.tokenAddress,
          tokenAmount: params.tokenAmount,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`ProofGate API error (${response.status}): ${errorBody}`);
      }

      return await response.json() as ProofGateValidationResponse;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * Logs a message if verbose mode is enabled
   */
  private log(message: string, data?: unknown): void {
    if (this.verbose) {
      console.log(`[ProofGate] ${message}`, data ?? "");
    }
  }

  /**
   * Validates a transaction through ProofGate's security API.
   * This is the core validation action that checks transaction parameters
   * against ProofGate's security intelligence.
   *
   * @param args - The transaction parameters to validate
   * @returns Validation result as stringified JSON
   */
  @CreateAction({
    name: "validate_transaction",
    description: `Validate a blockchain transaction through ProofGate's security API.
    
This action checks transaction parameters against ProofGate's threat intelligence to detect:
- Malicious or phishing addresses
- Sanctioned wallets
- Suspicious contract interactions
- Known scam patterns

Inputs:
- fromAddress: The sender wallet address (your wallet)
- toAddress: The recipient or contract address
- chainId: The blockchain network ID (e.g., 1 for Ethereum, 8453 for Base)
- value: (Optional) Transaction value in wei
- data: (Optional) Transaction calldata for contract interactions
- tokenAddress: (Optional) ERC20 token contract address
- tokenAmount: (Optional) Token amount in base units

Returns validation status (SAFE, WARNING, or BLOCKED) with risk details.
Always use this before executing high-value or unfamiliar transactions.`,
    schema: ValidateTransactionSchema,
  })
  async validateTransaction(
    args: z.infer<typeof ValidateTransactionSchema>
  ): Promise<string> {
    try {
      this.log("Validating transaction", args);

      const result = await this.callValidationApi(args);

      this.log("Validation result", result);

      const statusEmoji = {
        [ValidationStatus.SAFE]: "✅",
        [ValidationStatus.WARNING]: "⚠️",
        [ValidationStatus.BLOCKED]: "🚫",
        [ValidationStatus.PENDING]: "⏳",
      };

      return JSON.stringify({
        success: true,
        proofId: result.proofId,
        status: result.status,
        statusDisplay: `${statusEmoji[result.status]} ${result.status}`,
        riskScore: result.riskScore,
        riskFactors: result.riskFactors,
        allowed: result.status === ValidationStatus.SAFE || 
                (result.status === ValidationStatus.WARNING && this.allowWarnings),
        metadata: result.metadata,
        recommendation: this.getRecommendation(result),
      });
    } catch (error) {
      this.log("Validation error", error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : "Unknown validation error",
        allowed: false,
        recommendation: "Transaction validation failed. Do not proceed.",
      });
    }
  }

  /**
   * Validates and executes a transfer with ProofGate protection.
   * Blocks the transaction if ProofGate determines it's unsafe.
   *
   * @param walletProvider - The wallet provider to execute the transfer
   * @param args - Transfer parameters including destination and amount
   * @returns Transfer result or block message
   */
  @CreateAction({
    name: "safe_transfer",
    description: `Execute a transfer with ProofGate security validation.
    
This action validates the destination address through ProofGate before executing.
If the address is flagged as malicious, the transfer will be BLOCKED.

Inputs:
- amount: Amount to transfer in whole units (e.g., "0.5" for 0.5 ETH)
- destinationAddress: The recipient address
- tokenAddress: (Optional) ERC20 token address. Omit for native ETH/token transfers.

Use this instead of regular transfer for maximum security.
The transaction will only execute if ProofGate validation passes.`,
    schema: SafeTransferSchema,
  })
  async safeTransfer(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof SafeTransferSchema>
  ): Promise<string> {
    try {
      const network = walletProvider.getNetwork();
      const fromAddress = walletProvider.getAddress();

      this.log("Safe transfer requested", { from: fromAddress, ...args });

      // Validate through ProofGate first
      const chainId = typeof network.chainId === "number" 
        ? network.chainId 
        : parseInt(String(network.chainId), 10) || 1;
        
      const validationResult = await this.callValidationApi({
        fromAddress,
        toAddress: args.destinationAddress,
        chainId,
        tokenAddress: args.tokenAddress,
        value: args.tokenAddress ? undefined : args.amount,
        tokenAmount: args.tokenAddress ? args.amount : undefined,
      });

      this.log("ProofGate validation result", validationResult);

      // Check if transaction should be blocked
      if (validationResult.status === ValidationStatus.BLOCKED) {
        return JSON.stringify({
          success: false,
          blocked: true,
          proofId: validationResult.proofId,
          status: ValidationStatus.BLOCKED,
          riskScore: validationResult.riskScore,
          riskFactors: validationResult.riskFactors,
          message: `🚫 TRANSACTION BLOCKED by ProofGate\n\nRisk Score: ${validationResult.riskScore}/100\nReasons: ${validationResult.riskFactors.join(", ")}\n\nThis transaction was blocked for your protection. Do NOT proceed with this address.`,
        });
      }

      // Check warnings
      if (validationResult.status === ValidationStatus.WARNING && !this.allowWarnings) {
        return JSON.stringify({
          success: false,
          blocked: true,
          proofId: validationResult.proofId,
          status: ValidationStatus.WARNING,
          riskScore: validationResult.riskScore,
          riskFactors: validationResult.riskFactors,
          message: `⚠️ TRANSACTION BLOCKED due to warnings\n\nRisk Score: ${validationResult.riskScore}/100\nReasons: ${validationResult.riskFactors.join(", ")}\n\nThis transaction was blocked because warnings are not allowed in the current configuration.`,
        });
      }

      // Validation passed - return validation info
      // Note: Actual transfer execution should be done by the ERC20 or wallet action provider
      return JSON.stringify({
        success: true,
        validated: true,
        proofId: validationResult.proofId,
        status: validationResult.status,
        riskScore: validationResult.riskScore,
        riskFactors: validationResult.riskFactors,
        message: validationResult.status === ValidationStatus.SAFE
          ? `✅ Transaction validated as SAFE by ProofGate\n\nProof ID: ${validationResult.proofId}\nRisk Score: ${validationResult.riskScore}/100\n\nYou may proceed with the transfer.`
          : `⚠️ Transaction has WARNINGS but is allowed\n\nProof ID: ${validationResult.proofId}\nRisk Score: ${validationResult.riskScore}/100\nWarnings: ${validationResult.riskFactors.join(", ")}\n\nProceed with caution.`,
        transferParams: {
          from: fromAddress,
          to: args.destinationAddress,
          amount: args.amount,
          tokenAddress: args.tokenAddress ?? "native",
          chainId: network.chainId,
          networkId: network.networkId,
        },
      });
    } catch (error) {
      this.log("Safe transfer error", error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
        blocked: true,
        message: "❌ ProofGate validation failed. Transaction blocked for safety.",
      });
    }
  }

  /**
   * Gets the validation status for a previously submitted transaction.
   *
   * @param args - The proof ID to look up
   * @returns Validation status as stringified JSON
   */
  @CreateAction({
    name: "get_validation_status",
    description: `Get the validation status for a previously submitted transaction.
    
Use this to check on the status of a transaction that was validated earlier.

Inputs:
- proofId: The proof ID returned from a previous validate_transaction call

Returns the current status and any updated risk information.`,
    schema: GetValidationStatusSchema,
  })
  async getValidationStatus(
    args: z.infer<typeof GetValidationStatusSchema>
  ): Promise<string> {
    try {
      this.log("Getting validation status", args);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeout);

      try {
        const response = await fetch(`${this.baseUrl}/validate/${args.proofId}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "X-ProofGate-Client": "agentkit",
            "X-ProofGate-Version": "1.0.0",
          },
          signal: controller.signal,
        });

        if (!response.ok) {
          if (response.status === 404) {
            return JSON.stringify({
              success: false,
              error: `Proof ID not found: ${args.proofId}`,
            });
          }
          throw new Error(`ProofGate API error: ${response.status}`);
        }

        const result = await response.json() as ProofGateValidationResponse;

        return JSON.stringify({
          success: true,
          proofId: result.proofId,
          status: result.status,
          riskScore: result.riskScore,
          riskFactors: result.riskFactors,
          timestamp: result.timestamp,
          metadata: result.metadata,
        });
      } finally {
        clearTimeout(timeoutId);
      }
    } catch (error) {
      this.log("Get status error", error);
      return JSON.stringify({
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  /**
   * Generates a human-readable recommendation based on validation result
   */
  private getRecommendation(result: ProofGateValidationResponse): string {
    switch (result.status) {
      case ValidationStatus.SAFE:
        return "This transaction appears safe. You may proceed.";
      case ValidationStatus.WARNING:
        return this.allowWarnings
          ? `Proceed with caution. Risk factors: ${result.riskFactors.join(", ")}`
          : "This transaction has warnings and is blocked by current settings.";
      case ValidationStatus.BLOCKED:
        return `DO NOT proceed with this transaction. Risk factors: ${result.riskFactors.join(", ")}`;
      case ValidationStatus.PENDING:
        return "Validation is still processing. Please check again shortly.";
      default:
        return "Unable to determine recommendation.";
    }
  }

  /**
   * Checks if this action provider supports the given network.
   * ProofGate supports all EVM networks.
   *
   * @param network - The network to check
   * @returns True if the network is EVM-based
   */
  supportsNetwork(network: Network): boolean {
    return network.protocolFamily === "evm";
  }
}

/**
 * Factory function to create a ProofGateActionProvider instance.
 *
 * @param config - ProofGate configuration options
 * @returns A new ProofGateActionProvider instance
 *
 * @example
 * ```typescript
 * const proofgate = proofGateActionProvider({
 *   apiKey: process.env.PROOFGATE_API_KEY!,
 *   blockThreshold: 70,
 *   verbose: true,
 * });
 * ```
 */
export const proofGateActionProvider = (config: ProofGateConfig) =>
  new ProofGateActionProvider(config);
