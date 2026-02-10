// Model router for multi-provider configuration
import { ProviderConfig, ModelRoute, MultiProviderConfig } from '../types/config';

export interface ResolvedRoute {
    provider: ProviderConfig;
    targetModel: string;
    toolFormat: 'native' | 'xml';
    providerType: 'anthropic' | 'openai-compatible';
}

export class ModelRouter {
    private readonly modelMap: Map<string, ModelRoute>;
    private readonly providerMap: Map<string, ProviderConfig>;
    private readonly config: MultiProviderConfig;

    constructor(config: MultiProviderConfig) {
        this.config = config;
        this.modelMap = new Map();
        this.providerMap = new Map();

        // Build provider map
        for (const provider of config.providers) {
            this.providerMap.set(provider.name, provider);
        }

        // Build model map, checking for duplicate model IDs
        for (const model of config.models) {
            if (this.modelMap.has(model.modelId)) {
                throw new Error(
                    `Duplicate model ID "${model.modelId}": each model ID must be unique`
                );
            }
            this.modelMap.set(model.modelId, model);
        }

        // Validate that all model routes reference existing providers
        for (const model of config.models) {
            if (!this.providerMap.has(model.provider)) {
                throw new Error(
                    `Model "${model.modelId}" references unknown provider "${model.provider}". ` +
                    `Available providers: ${Array.from(this.providerMap.keys()).join(', ')}`
                );
            }
        }
    }

    /**
     * Resolve a model ID to its provider and configuration.
     * Returns null if the model ID is not found.
     */
    resolve(modelId: string): ResolvedRoute | null {
        const modelRoute = this.modelMap.get(modelId);
        if (!modelRoute) {
            return null;
        }

        const provider = this.providerMap.get(modelRoute.provider);
        if (!provider) {
            // This should never happen due to constructor validation,
            // but handle it defensively
            return null;
        }

        const toolFormat: 'native' | 'xml' =
            modelRoute.toolFormat ??
            provider.toolFormat ??
            this.config.defaultToolFormat ??
            'native';

        return {
            provider,
            targetModel: modelRoute.targetModel,
            toolFormat,
            providerType: provider.type,
        };
    }

    /**
     * Get all configured model IDs.
     */
    getModelIds(): string[] {
        return Array.from(this.modelMap.keys());
    }

    /**
     * Get all configured providers.
     */
    getProviders(): ProviderConfig[] {
        return Array.from(this.providerMap.values());
    }
}
