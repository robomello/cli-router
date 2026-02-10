// Configuration file management utilities
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
    AdapterConfig,
    MultiProviderConfig,
    ClaudeJson,
    ClaudeSettings,
    isMultiProviderConfig
} from '../types/config';

const CONFIG_DIR = path.join(os.homedir(), '.cli-router');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

/**
 * Migrate a v1 AdapterConfig to v2 MultiProviderConfig format.
 * Wraps the single backend into a "default" openai-compatible provider.
 */
export function migrateConfig(old: AdapterConfig): MultiProviderConfig {
    return {
        version: 2,
        providers: [
            {
                name: 'default',
                type: 'openai-compatible',
                baseUrl: old.baseUrl,
                apiKey: old.apiKey,
                toolFormat: old.toolFormat,
            },
        ],
        models: [
            { modelId: old.models.opus, provider: 'default', targetModel: old.models.opus },
            { modelId: old.models.sonnet, provider: 'default', targetModel: old.models.sonnet },
            { modelId: old.models.haiku, provider: 'default', targetModel: old.models.haiku },
        ],
        pickerSlots: {
            opus: old.models.opus,
            sonnet: old.models.sonnet,
            haiku: old.models.haiku,
        },
        defaultToolFormat: old.toolFormat,
        port: old.port,
    };
}

/**
 * Load configuration from ~/.cli-router/config.json
 * Automatically migrates v1 configs to v2 format in memory (does not overwrite file).
 */
export function loadConfig(): MultiProviderConfig | null {
    try {
        if (!fs.existsSync(CONFIG_FILE)) {
            return null;
        }
        const content = fs.readFileSync(CONFIG_FILE, 'utf-8');
        const raw = JSON.parse(content);

        // v2 config - return as-is
        if (raw.version === 2) {
            return raw as MultiProviderConfig;
        }

        // v1 config - migrate in memory
        return migrateConfig(raw as AdapterConfig);
    } catch (error) {
        return null;
    }
}

/**
 * Save configuration to ~/.cli-router/config.json
 */
export function saveConfig(config: AdapterConfig | MultiProviderConfig): void {
    // Ensure directory exists
    if (!fs.existsSync(CONFIG_DIR)) {
        fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }

    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), 'utf-8');
}

/**
 * Check if configuration exists
 */
export function configExists(): boolean {
    return fs.existsSync(CONFIG_FILE);
}

/**
 * Get the config directory path
 */
export function getConfigDir(): string {
    return CONFIG_DIR;
}

// Claude settings file paths
const CLAUDE_JSON_PATH = path.join(os.homedir(), '.claude.json');
const CLAUDE_SETTINGS_DIR = path.join(os.homedir(), '.claude');
const CLAUDE_SETTINGS_PATH = path.join(CLAUDE_SETTINGS_DIR, 'settings.json');

/**
 * Update ~/.claude.json to set hasCompletedOnboarding
 */
export function updateClaudeJson(): void {
    let claudeJson: ClaudeJson = {};

    try {
        if (fs.existsSync(CLAUDE_JSON_PATH)) {
            const content = fs.readFileSync(CLAUDE_JSON_PATH, 'utf-8');
            claudeJson = JSON.parse(content);
        }
    } catch {
        // Start fresh if file is corrupted
        claudeJson = {};
    }

    claudeJson.hasCompletedOnboarding = true;
    fs.writeFileSync(CLAUDE_JSON_PATH, JSON.stringify(claudeJson, null, 2), 'utf-8');
}

/**
 * Update ~/.claude/settings.json with proxy environment variables.
 * Accepts picker slots for model mapping.
 */
export function updateClaudeSettings(
    proxyUrl: string,
    models: { opus: string; sonnet: string; haiku: string }
): void {
    // Ensure directory exists
    if (!fs.existsSync(CLAUDE_SETTINGS_DIR)) {
        fs.mkdirSync(CLAUDE_SETTINGS_DIR, { recursive: true });
    }

    let settings: ClaudeSettings = {};

    try {
        if (fs.existsSync(CLAUDE_SETTINGS_PATH)) {
            const content = fs.readFileSync(CLAUDE_SETTINGS_PATH, 'utf-8');
            settings = JSON.parse(content);
        }
    } catch {
        // Start fresh if file is corrupted
        settings = {};
    }

    // Merge env settings
    settings.env = {
        ...(settings.env || {}),
        ANTHROPIC_BASE_URL: proxyUrl,
        ANTHROPIC_AUTH_TOKEN: 'default',
        ANTHROPIC_DEFAULT_OPUS_MODEL: models.opus,
        ANTHROPIC_DEFAULT_SONNET_MODEL: models.sonnet,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: models.haiku,
    };

    fs.writeFileSync(CLAUDE_SETTINGS_PATH, JSON.stringify(settings, null, 2), 'utf-8');
}

/**
 * Get paths for display purposes
 */
export function getClaudePaths(): { claudeJson: string; claudeSettings: string } {
    return {
        claudeJson: CLAUDE_JSON_PATH,
        claudeSettings: CLAUDE_SETTINGS_PATH,
    };
}
