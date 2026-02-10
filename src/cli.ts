#!/usr/bin/env node
// CLI entry point for cli-router
import { Command } from 'commander';
import inquirer from 'inquirer';
import { MultiProviderConfig, ProviderConfig, ModelRoute } from './types/config';
import {
    loadConfig,
    saveConfig,
    updateClaudeJson,
    updateClaudeSettings
} from './utils/config';
import { createServer, findAvailablePort } from './server';
import { UI } from './utils/ui';
import { checkForUpdates } from './utils/update';
import { getMetadata } from './utils/metadata';
import { version } from '../package.json';

const program = new Command();

program
    .name('cli-router')
    .description('Multi-provider proxy router for Claude Code')
    .version(version);

program
    .option('-p, --port <port>', 'Port to run the proxy server on', '3080')
    .option('-r, --reconfigure', 'Force reconfiguration even if config exists')
    .option('--no-claude-settings', 'Skip updating Claude Code settings files')
    .action(async (options) => {
        UI.banner();
        UI.header('Route any model to Claude Code');

        try {
            // Initialize metadata (creates metadata.json on first run)
            getMetadata();

            // Step 1: Update ~/.claude.json for onboarding skip (if enabled)
            if (options.claudeSettings) {
                updateClaudeJson();
                UI.statusDone(true, 'Initialized CLI Router');
            } else {
                UI.info('Skipping Claude settings update (--no-claude-settings)');
            }

            // Step 2: Load or create configuration
            let config = loadConfig();

            if (!config || options.reconfigure) {
                UI.log(''); // Spacing
                config = await promptForMultiProviderConfiguration();
                saveConfig(config);
                console.log(`\x1b[2m✔\x1b[0m Tool Format: ${UI.dim(`[${config.defaultToolFormat?.toUpperCase() || 'NATIVE'}]`)}`);
                UI.info('Creating CLI Router API...');
            } else {
                UI.info('Using existing configuration');
                console.log(`\x1b[2m✔\x1b[0m Tool Format: ${UI.dim(`[${config.defaultToolFormat?.toUpperCase() || 'NATIVE'}]`)}`);
            }

            // Step 3: Find available port and start server
            const preferredPort = config.port || parseInt(options.port, 10) || 3080;
            const port = await findAvailablePort(preferredPort);

            const server = createServer(config);
            const proxyUrl = await server.start(port);
            UI.statusDone(true, `CLI Router running at ${UI.newUrl(proxyUrl)}`);

            // Step 4: Update Claude Code settings (if enabled)
            if (options.claudeSettings) {
                updateClaudeSettings(proxyUrl, config.pickerSlots);
                UI.statusDone(true, 'Models configured:');

                // Display picker slot models
                UI.table([
                    { label: 'Opus', value: config.pickerSlots.opus },
                    { label: 'Sonnet', value: config.pickerSlots.sonnet },
                    { label: 'Haiku', value: config.pickerSlots.haiku }
                ]);

                // Display extra models (not in picker slots)
                const pickerIds = new Set([config.pickerSlots.opus, config.pickerSlots.sonnet, config.pickerSlots.haiku]);
                const extraModels = config.models.filter(m => !pickerIds.has(m.modelId));
                if (extraModels.length > 0) {
                    UI.info('Extra models (use /model <id> in Claude Code):');
                    UI.table(extraModels.map(m => ({
                        label: m.modelId,
                        value: `${m.provider} → ${m.targetModel}`
                    })));
                }
            } else {
                UI.info('Claude Code settings not updated (use manual configuration)');
                UI.hint(`Set ANTHROPIC_BASE_URL=${proxyUrl} in your Claude Code settings`);
            }

            // Display providers summary
            UI.info(`Providers: ${config.providers.map(p => p.name).join(', ')}`);

            UI.success('CLI Router is ready!');
            UI.info('Open a new terminal tab and run Claude Code.');
            UI.hint('Press Ctrl+C to stop the proxy server.');

            // Non-blocking update check
            checkForUpdates().then(update => {
                if (update?.hasUpdate) {
                    UI.updateNotify(update.current, update.latest);
                }
                UI.log('');
            });

            // Keep the process running
            process.on('SIGINT', async () => {
                UI.log('');
                await server.stop();
                UI.success('CLI Router stopped');
                process.exit(0);
            });

        } catch (error) {
            UI.statusDone(false, 'An error occurred');
            UI.error('Setup failed', error as Error);
            process.exit(1);
        }
    });

// --- Provider type defaults ---

const PROVIDER_DEFAULTS: Record<string, { baseUrl: string; type: 'anthropic' | 'openai-compatible' }> = {
    'Anthropic': { baseUrl: 'https://api.anthropic.com', type: 'anthropic' },
    'OpenAI': { baseUrl: 'https://api.openai.com/v1', type: 'openai-compatible' },
    'Google Gemini': { baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', type: 'openai-compatible' },
    'Custom': { baseUrl: '', type: 'openai-compatible' },
};

/**
 * Prompt user for multi-provider configuration
 */
async function promptForMultiProviderConfiguration(): Promise<MultiProviderConfig> {
    const prefix = UI.dim('?');

    // Ask for setup mode
    const modeAnswer = await inquirer.prompt([{
        type: 'list',
        name: 'mode',
        prefix,
        message: 'Setup mode:',
        choices: [
            { name: 'Quick setup (single OpenAI-compatible provider)', value: 'quick' },
            { name: 'Multi-provider setup (Anthropic + OpenAI + Gemini + more)', value: 'multi' }
        ],
        default: 'multi'
    }]);

    if (modeAnswer.mode === 'quick') {
        return await promptQuickSetup();
    }

    return await promptMultiProviderSetup();
}

/**
 * Quick setup: single openai-compatible provider (backward-compatible flow)
 */
async function promptQuickSetup(): Promise<MultiProviderConfig> {
    const prefix = UI.dim('?');

    const answers = await inquirer.prompt([
        {
            type: 'input',
            name: 'baseUrl',
            prefix,
            message: 'OpenAI-compatible base URL:',
            default: 'https://api.openai.com/v1',
            transformer: (input: string) => UI.highlight(input),
            validate: (input: string) => {
                try { new URL(input); return true; }
                catch { return 'Please enter a valid URL'; }
            },
        },
        {
            type: 'password',
            name: 'apiKey',
            prefix,
            message: 'API Key:',
            mask: '*',
            validate: (input: string) => input.trim() ? true : 'API key is required',
        },
        {
            type: 'input',
            name: 'opusModel',
            prefix,
            message: 'Model for Opus slot:',
            transformer: (input: string) => UI.highlight(input),
            validate: (input: string) => input.trim() ? true : 'Model name is required',
        },
    ]);

    const opusModel = answers.opusModel.trim();

    const sonnetAnswer = await inquirer.prompt([{
        type: 'input',
        name: 'sonnetModel',
        prefix,
        message: 'Model for Sonnet slot:',
        transformer: (input: string) => input ? UI.highlight(input) : '',
    }]);
    const sonnetModel = sonnetAnswer.sonnetModel.trim() || opusModel;
    if (!sonnetAnswer.sonnetModel.trim()) {
        process.stdout.write('\x1b[1A\x1b[2K');
        console.log(`${prefix} Model for Sonnet slot: ${UI.dim(`[${opusModel}]`)}`);
    }

    const haikuAnswer = await inquirer.prompt([{
        type: 'input',
        name: 'haikuModel',
        prefix,
        message: 'Model for Haiku slot:',
        transformer: (input: string) => input ? UI.highlight(input) : '',
    }]);
    const haikuModel = haikuAnswer.haikuModel.trim() || sonnetModel;
    if (!haikuAnswer.haikuModel.trim()) {
        process.stdout.write('\x1b[1A\x1b[2K');
        console.log(`${prefix} Model for Haiku slot: ${UI.dim(`[${sonnetModel}]`)}`);
    }

    const toolFormat = await promptForToolCallingStyle();

    return {
        version: 2,
        providers: [{
            name: 'default',
            type: 'openai-compatible',
            baseUrl: answers.baseUrl.trim(),
            apiKey: answers.apiKey.trim(),
            toolFormat,
        }],
        models: [
            { modelId: opusModel, provider: 'default', targetModel: opusModel },
            { modelId: sonnetModel, provider: 'default', targetModel: sonnetModel },
            { modelId: haikuModel, provider: 'default', targetModel: haikuModel },
        ],
        pickerSlots: { opus: opusModel, sonnet: sonnetModel, haiku: haikuModel },
        defaultToolFormat: toolFormat,
    };
}

/**
 * Multi-provider setup: configure multiple providers and model routes
 */
async function promptMultiProviderSetup(): Promise<MultiProviderConfig> {
    const prefix = UI.dim('?');
    const providers: ProviderConfig[] = [];
    const models: ModelRoute[] = [];

    UI.info('Configure your providers:');
    UI.log('');

    // Provider setup loop
    let addMore = true;
    while (addMore) {
        const provider = await promptForProvider(providers.length + 1);
        providers.push(provider);

        if (providers.length >= 2) {
            const continueAnswer = await inquirer.prompt([{
                type: 'confirm',
                name: 'addMore',
                prefix,
                message: 'Add another provider?',
                default: false,
            }]);
            addMore = continueAnswer.addMore;
        } else {
            const continueAnswer = await inquirer.prompt([{
                type: 'confirm',
                name: 'addMore',
                prefix,
                message: 'Add another provider?',
                default: true,
            }]);
            addMore = continueAnswer.addMore;
        }
    }

    UI.log('');
    UI.info('Configure picker slot models (Opus / Sonnet / Haiku):');
    UI.log('');

    const providerNames = providers.map(p => p.name);

    // Configure 3 picker slot models
    const opusModel = await promptForModelRoute('Opus', providerNames, prefix);
    models.push(opusModel);

    const sonnetModel = await promptForModelRoute('Sonnet', providerNames, prefix);
    models.push(sonnetModel);

    const haikuModel = await promptForModelRoute('Haiku', providerNames, prefix);
    models.push(haikuModel);

    // Extra models loop
    UI.log('');
    const extraAnswer = await inquirer.prompt([{
        type: 'confirm',
        name: 'addExtra',
        prefix,
        message: 'Add extra models? (accessible via /model <id> in Claude Code)',
        default: false,
    }]);

    if (extraAnswer.addExtra) {
        let addMoreModels = true;
        while (addMoreModels) {
            const extraModel = await promptForModelRoute('Extra model', providerNames, prefix);
            models.push(extraModel);

            const continueAnswer = await inquirer.prompt([{
                type: 'confirm',
                name: 'addMore',
                prefix,
                message: 'Add another extra model?',
                default: false,
            }]);
            addMoreModels = continueAnswer.addMore;
        }
    }

    // Default tool format
    const toolFormat = await promptForToolCallingStyle();

    // Show summary
    UI.log('');
    UI.info('Configuration summary:');
    UI.table(providers.map(p => ({
        label: p.name,
        value: `${p.type} → ${p.baseUrl}`
    })));
    UI.table(models.map(m => ({
        label: m.modelId,
        value: `${m.provider} → ${m.targetModel}`
    })));

    return {
        version: 2,
        providers,
        models,
        pickerSlots: {
            opus: opusModel.modelId,
            sonnet: sonnetModel.modelId,
            haiku: haikuModel.modelId,
        },
        defaultToolFormat: toolFormat,
    };
}

/**
 * Prompt for a single provider configuration
 */
async function promptForProvider(index: number): Promise<ProviderConfig> {
    const prefix = UI.dim('?');

    UI.info(`Provider #${index}:`);

    const presetAnswer = await inquirer.prompt([{
        type: 'list',
        name: 'preset',
        prefix,
        message: 'Select provider:',
        choices: Object.keys(PROVIDER_DEFAULTS),
    }]);

    const preset = PROVIDER_DEFAULTS[presetAnswer.preset];
    let name = presetAnswer.preset;
    let baseUrl = preset.baseUrl;
    let type = preset.type;

    if (presetAnswer.preset === 'Custom') {
        const customAnswers = await inquirer.prompt([
            {
                type: 'input',
                name: 'name',
                prefix,
                message: 'Provider name:',
                transformer: (input: string) => UI.highlight(input),
                validate: (input: string) => input.trim() ? true : 'Name is required',
            },
            {
                type: 'list',
                name: 'type',
                prefix,
                message: 'Provider type:',
                choices: [
                    { name: 'OpenAI-compatible', value: 'openai-compatible' },
                    { name: 'Anthropic', value: 'anthropic' },
                ],
            },
            {
                type: 'input',
                name: 'baseUrl',
                prefix,
                message: 'Base URL:',
                transformer: (input: string) => UI.highlight(input),
                validate: (input: string) => {
                    try { new URL(input); return true; }
                    catch { return 'Please enter a valid URL'; }
                },
            },
        ]);
        name = customAnswers.name.trim();
        type = customAnswers.type;
        baseUrl = customAnswers.baseUrl.trim();
    }

    const apiKeyAnswer = await inquirer.prompt([{
        type: 'password',
        name: 'apiKey',
        prefix,
        message: `${name} API Key:`,
        mask: '*',
        validate: (input: string) => input.trim() ? true : 'API key is required',
    }]);

    // For openai-compatible, ask about tool format
    let toolFormat: 'native' | 'xml' | undefined;
    if (type === 'openai-compatible') {
        const toolAnswer = await inquirer.prompt([{
            type: 'list',
            name: 'toolFormat',
            prefix,
            message: `Tool format for ${name}:`,
            choices: [
                { name: 'Native (Recommended for OpenAI/Gemini)', value: 'native' },
                { name: 'XML', value: 'xml' },
            ],
            default: 'native'
        }]);
        toolFormat = toolAnswer.toolFormat;
    }

    return {
        name,
        type: type as 'anthropic' | 'openai-compatible',
        baseUrl,
        apiKey: apiKeyAnswer.apiKey.trim(),
        toolFormat,
    };
}

/**
 * Prompt for a model route (maps modelId → provider + targetModel)
 */
async function promptForModelRoute(slotLabel: string, providerNames: string[], prefix: string): Promise<ModelRoute> {
    let providerName: string;

    if (providerNames.length === 1) {
        providerName = providerNames[0];
    } else {
        const providerAnswer = await inquirer.prompt([{
            type: 'list',
            name: 'provider',
            prefix,
            message: `${slotLabel} - provider:`,
            choices: providerNames,
        }]);
        providerName = providerAnswer.provider;
    }

    const modelAnswer = await inquirer.prompt([
        {
            type: 'input',
            name: 'modelId',
            prefix,
            message: `${slotLabel} - model ID (what Claude Code sees):`,
            transformer: (input: string) => UI.highlight(input),
            validate: (input: string) => input.trim() ? true : 'Model ID is required',
        },
        {
            type: 'input',
            name: 'targetModel',
            prefix,
            message: `${slotLabel} - target model (actual API model):`,
            transformer: (input: string) => UI.highlight(input),
            validate: (input: string) => input.trim() ? true : 'Target model is required',
        },
    ]);

    return {
        modelId: modelAnswer.modelId.trim(),
        provider: providerName,
        targetModel: modelAnswer.targetModel.trim(),
    };
}

/**
 * Prompt for tool calling style
 */
async function promptForToolCallingStyle(): Promise<'native' | 'xml'> {
    const prefix = UI.dim('?');

    const toolSupportAnswer = await inquirer.prompt([{
        type: 'list',
        name: 'supportsTools',
        prefix,
        message: 'Do your models support tool/function calling?',
        choices: [
            { name: 'Yes', value: true },
            { name: 'No', value: false }
        ],
        default: true
    }]);

    if (toolSupportAnswer.supportsTools) {
        const toolTypeAnswer = await inquirer.prompt([{
            type: 'list',
            name: 'toolType',
            prefix,
            message: 'Select default tool/function type:',
            choices: [
                { name: 'XML (Recommended)', value: 'xml' },
                { name: 'Native (Openai Format)', value: 'native' }
            ],
            default: 'xml'
        }]);
        return toolTypeAnswer.toolType as 'native' | 'xml';
    } else {
        console.log(`\x1b[32m✔\x1b[0m Tool Format: ${UI.dim('[XML]')}`);
        return 'xml';
    }
}

// Run the CLI
program.parse();
