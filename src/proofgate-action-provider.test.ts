import "reflect-metadata";
import { ValidationStatus } from "./schemas";

// Mock the entire @coinbase/agentkit module
jest.mock("@coinbase/agentkit", () => ({
  ActionProvider: class MockActionProvider {
    name: string;
    actionProviders: unknown[];
    constructor(name: string, actionProviders: unknown[]) {
      this.name = name;
      this.actionProviders = actionProviders;
    }
    getActions() {
      return [];
    }
  },
  CreateAction: () => {
    return (_target: object, _propertyKey: string, descriptor: PropertyDescriptor) => {
      return descriptor;
    };
  },
}));

// Import after mocking
import { ProofGateActionProvider, proofGateActionProvider } from "./proofgate-action-provider";

// Mock fetch globally
const mockFetch = jest.fn();
global.fetch = mockFetch;

describe("ProofGateActionProvider", () => {
  const mockConfig = {
    apiKey: "test-api-key",
    baseUrl: "https://test.proofgate.xyz/api/v1",
    blockThreshold: 70,
    warnThreshold: 40,
    verbose: false,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("constructor", () => {
    it("should create an instance with valid config", () => {
      const provider = proofGateActionProvider(mockConfig);
      expect(provider).toBeInstanceOf(ProofGateActionProvider);
      expect(provider.name).toBe("proofgate");
    });

    it("should throw error when API key is missing", () => {
      expect(() => proofGateActionProvider({ apiKey: "" })).toThrow(
        "ProofGate API key is required"
      );
    });

    it("should use default values when optional config is omitted", () => {
      const provider = proofGateActionProvider({ apiKey: "test-key" });
      expect(provider).toBeInstanceOf(ProofGateActionProvider);
    });
  });

  describe("validateTransaction", () => {
    it("should return SAFE status for clean address", async () => {
      const mockResponse = {
        proofId: "550e8400-e29b-41d4-a716-446655440000",
        status: ValidationStatus.SAFE,
        riskScore: 10,
        riskFactors: [],
        timestamp: new Date().toISOString(),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.validateTransaction({
        fromAddress: "0x1234567890123456789012345678901234567890",
        toAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        chainId: 1,
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.status).toBe(ValidationStatus.SAFE);
      expect(parsed.allowed).toBe(true);
      expect(parsed.proofId).toBe(mockResponse.proofId);
    });

    it("should return BLOCKED status for malicious address", async () => {
      const mockResponse = {
        proofId: "550e8400-e29b-41d4-a716-446655440001",
        status: ValidationStatus.BLOCKED,
        riskScore: 95,
        riskFactors: ["Known phishing address", "Sanctioned wallet"],
        timestamp: new Date().toISOString(),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.validateTransaction({
        fromAddress: "0x1234567890123456789012345678901234567890",
        toAddress: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
        chainId: 1,
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.status).toBe(ValidationStatus.BLOCKED);
      expect(parsed.allowed).toBe(false);
      expect(parsed.riskFactors).toContain("Known phishing address");
    });

    it("should handle API errors gracefully", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => "Internal Server Error",
      });

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.validateTransaction({
        fromAddress: "0x1234567890123456789012345678901234567890",
        toAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        chainId: 1,
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("ProofGate API error");
      expect(parsed.allowed).toBe(false);
    });

    it("should handle network errors gracefully", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.validateTransaction({
        fromAddress: "0x1234567890123456789012345678901234567890",
        toAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        chainId: 1,
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(false);
      expect(parsed.error).toBe("Network error");
    });
  });

  describe("safeTransfer", () => {
    const mockWalletProvider = {
      getNetwork: () => ({ chainId: "8453", networkId: "base-mainnet", protocolFamily: "evm" }),
      getAddress: () => "0x1234567890123456789012345678901234567890",
      getName: () => "test_wallet_provider",
    };

    it("should validate and allow safe transfers", async () => {
      const mockResponse = {
        proofId: "550e8400-e29b-41d4-a716-446655440002",
        status: ValidationStatus.SAFE,
        riskScore: 5,
        riskFactors: [],
        timestamp: new Date().toISOString(),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const provider = proofGateActionProvider(mockConfig);
      // @ts-expect-error - Mock wallet provider
      const result = await provider.safeTransfer(mockWalletProvider, {
        amount: "1.0",
        destinationAddress: "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd",
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.validated).toBe(true);
      expect(parsed.status).toBe(ValidationStatus.SAFE);
    });

    it("should block transfer to malicious address", async () => {
      const mockResponse = {
        proofId: "550e8400-e29b-41d4-a716-446655440003",
        status: ValidationStatus.BLOCKED,
        riskScore: 90,
        riskFactors: ["Tornado Cash interaction"],
        timestamp: new Date().toISOString(),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const provider = proofGateActionProvider(mockConfig);
      // @ts-expect-error - Mock wallet provider
      const result = await provider.safeTransfer(mockWalletProvider, {
        amount: "1.0",
        destinationAddress: "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(false);
      expect(parsed.blocked).toBe(true);
      expect(parsed.status).toBe(ValidationStatus.BLOCKED);
    });
  });

  describe("getValidationStatus", () => {
    it("should retrieve validation status by proof ID", async () => {
      const mockResponse = {
        proofId: "550e8400-e29b-41d4-a716-446655440000",
        status: ValidationStatus.SAFE,
        riskScore: 10,
        riskFactors: [],
        timestamp: new Date().toISOString(),
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => mockResponse,
      });

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.getValidationStatus({
        proofId: "550e8400-e29b-41d4-a716-446655440000",
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(true);
      expect(parsed.proofId).toBe(mockResponse.proofId);
      expect(parsed.status).toBe(ValidationStatus.SAFE);
    });

    it("should handle not found proof ID", async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
      });

      const provider = proofGateActionProvider(mockConfig);
      const result = await provider.getValidationStatus({
        proofId: "550e8400-e29b-41d4-a716-446655440999",
      });

      const parsed = JSON.parse(result);
      expect(parsed.success).toBe(false);
      expect(parsed.error).toContain("not found");
    });
  });

  describe("supportsNetwork", () => {
    it("should support EVM networks", () => {
      const provider = proofGateActionProvider(mockConfig);
      expect(
        provider.supportsNetwork({
          protocolFamily: "evm",
          networkId: "base-mainnet",
          chainId: "8453",
        })
      ).toBe(true);
    });

    it("should not support non-EVM networks", () => {
      const provider = proofGateActionProvider(mockConfig);
      expect(
        provider.supportsNetwork({
          protocolFamily: "solana",
          networkId: "solana-mainnet",
        })
      ).toBe(false);
    });
  });
});
