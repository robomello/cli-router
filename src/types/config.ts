// Configuration types for cli-router

// --- V1 (legacy) config types ---

export interface AdapterConfig {
    baseUrl: string;
    apiKey: string;
    models: ModelConfig;
    toolFormat?: 'native' | 'xml';  // Default: 'native'
    port?: number;
}

export interface ModelConfig {
    opus: string;
    sonnet: string;
    haiku: string;
}

// --- V2 multi-provider config types ---

export interface ProviderConfig {
    name: string;
    type: 'anthropic' | 'openai-compatible';
    baseUrl: string;
    apiKey: string;
    toolFormat?: 'native' | 'xml';
}

export interface ModelRoute {
    modelId: string;
    provider: string;
    targetModel: string;
    toolFormat?: 'native' | 'xml';
}

export interface MultiProviderConfig {
    version: 2;
    providers: ProviderConfig[];
    models: ModelRoute[];
    pickerSlots: { opus: string; sonnet: string; haiku: string };
    defaultToolFormat?: 'native' | 'xml';
    port?: number;
}

/**
 * Type guard to distinguish v2 multi-provider config from v1 legacy config
 */
export function isMultiProviderConfig(config: AdapterConfig | MultiProviderConfig): config is MultiProviderConfig {
    return 'version' in config && (config as MultiProviderConfig).version === 2;
}

// --- Shared types ---

export interface ClaudeSettings {
    env?: Record<string, string>;
    [key: string]: unknown; // Preserve other settings
}

export interface ClaudeJson {
    hasCompletedOnboarding?: boolean;
    [key: string]: unknown; // Preserve other settings
}
