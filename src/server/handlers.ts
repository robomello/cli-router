// Proxy server request handlers
import { FastifyRequest, FastifyReply } from 'fastify';
import OpenAI from 'openai';
import { AnthropicMessageRequest } from '../types/anthropic';
import { MultiProviderConfig, ProviderConfig } from '../types/config';
import { ModelRouter } from './router';
import { handleAnthropicPassthrough } from './anthropicPassthrough';
import { convertRequestToOpenAI } from '../converters/request';
import { convertResponseToAnthropic, createErrorResponse } from '../converters/response';
import { streamOpenAIToAnthropic } from '../converters/streaming';
import { streamXmlOpenAIToAnthropic } from '../converters/xmlStreaming';
import { validateAnthropicRequest, formatValidationErrors } from '../utils/validation';
import { logger, RequestLogger } from '../utils/logger';
import { recordUsage } from '../utils/tokenUsage';
import { recordError } from '../utils/errorLog';

// Request ID counter for unique identification
let requestIdCounter = 0;

function generateRequestId(): string {
    requestIdCounter++;
    const timestamp = Date.now().toString(36);
    const counter = requestIdCounter.toString(36).padStart(4, '0');
    return `req_${timestamp}_${counter} `;
}

/**
 * Handle POST /v1/messages requests with multi-provider routing
 */
export function createMessagesHandler(config: MultiProviderConfig, router: ModelRouter) {
    // Pre-create and cache one OpenAI SDK client per openai-compatible provider
    const openaiClients = new Map<string, OpenAI>();
    for (const provider of config.providers) {
        if (provider.type === 'openai-compatible') {
            openaiClients.set(provider.name, new OpenAI({
                baseURL: provider.baseUrl,
                apiKey: provider.apiKey,
            }));
        }
    }

    return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
        const requestId = generateRequestId();
        const log = logger.withRequestId(requestId);

        // Add request ID to response headers for client tracing
        reply.header('X-Request-Id', requestId);

        try {
            // Validate request before processing
            const validation = validateAnthropicRequest(request.body);
            if (!validation.valid) {
                const errorMessage = formatValidationErrors(validation.errors);
                log.warn('Invalid request', { errors: validation.errors });
                const errorResponse = createErrorResponse(new Error(errorMessage), 400);
                reply.code(400).send({ error: errorResponse.error });
                return;
            }

            const anthropicRequest = request.body as AnthropicMessageRequest;
            const requestedModel = anthropicRequest.model;
            const isStreaming = anthropicRequest.stream ?? false;

            // Resolve model to provider
            const route = router.resolve(requestedModel);
            if (!route) {
                log.warn('Unknown model', { model: requestedModel });
                const errorResponse = createErrorResponse(
                    new Error(`Model "${requestedModel}" is not configured. Available models: ${router.getModelIds().join(', ')}`),
                    404
                );
                reply.code(404).send({ error: errorResponse.error });
                return;
            }

            log.info(`→ ${requestedModel} → ${route.provider.name}/${route.targetModel} [sent]`);

            // Route to the appropriate handler based on provider type
            if (route.providerType === 'anthropic') {
                await handleAnthropicPassthrough(anthropicRequest, route.provider, route.targetModel, reply, log);
            } else {
                // OpenAI-compatible provider
                const openai = openaiClients.get(route.provider.name)!;
                const toolStyle = route.toolFormat;

                // Convert request to OpenAI format
                const openaiRequest = convertRequestToOpenAI(anthropicRequest, route.targetModel, toolStyle);

                // Log tool calling mode when tools are present
                if (toolStyle === 'xml' && anthropicRequest.tools?.length) {
                    log.info(`Using XML tool calling mode (${anthropicRequest.tools.length} tools)`);
                }

                if (isStreaming) {
                    if (toolStyle === 'xml') {
                        await handleXmlStreamingRequest(openai, openaiRequest, reply, requestedModel, route.provider.baseUrl, log);
                    } else {
                        await handleStreamingRequest(openai, openaiRequest, reply, requestedModel, route.provider.baseUrl, log);
                    }
                } else {
                    await handleNonStreamingRequest(openai, openaiRequest, reply, requestedModel, route.provider.baseUrl, log);
                }
            }

            log.info(`← ${requestedModel} [received]`);
        } catch (error) {
            const body = request.body as any;
            const route = router.resolve(body?.model);
            handleError(error as Error, reply, log, {
                requestId,
                provider: route?.provider.baseUrl ?? 'unknown',
                modelName: body?.model ?? 'unknown',
                streaming: body?.stream ?? false
            });
        }
    };
}

/**
 * Handle non-streaming API request
 */
async function handleNonStreamingRequest(
    openai: OpenAI,
    openaiRequest: any,
    reply: FastifyReply,
    originalModel: string,
    provider: string,
    log: RequestLogger
): Promise<void> {
    log.debug('Making non-streaming request');

    const response = await openai.chat.completions.create({
        ...openaiRequest,
        stream: false,
    });

    log.debug('Response received', {
        finishReason: response.choices[0]?.finish_reason,
        usage: response.usage
    });

    // Record token usage
    if (response.usage) {
        recordUsage({
            provider,
            modelName: originalModel,
            model: response.model,
            inputTokens: response.usage.prompt_tokens,
            outputTokens: response.usage.completion_tokens,
            cachedInputTokens: response.usage.prompt_tokens_details?.cached_tokens,
            streaming: false
        });
    }

    const anthropicResponse = convertResponseToAnthropic(response as any, originalModel);
    reply.send(anthropicResponse);
}

/**
 * Handle streaming API request
 */
async function handleStreamingRequest(
    openai: OpenAI,
    openaiRequest: any,
    reply: FastifyReply,
    originalModel: string,
    provider: string,
    log: RequestLogger
): Promise<void> {
    log.debug('Making streaming request');

    const stream = await openai.chat.completions.create({
        ...openaiRequest,
        stream: true,
    } as OpenAI.ChatCompletionCreateParamsStreaming);

    await streamOpenAIToAnthropic(stream as any, reply, originalModel, provider);
    log.debug('Streaming completed');
}

/**
 * Handle XML streaming API request (for models without native tool calling)
 */
async function handleXmlStreamingRequest(
    openai: OpenAI,
    openaiRequest: any,
    reply: FastifyReply,
    originalModel: string,
    provider: string,
    log: RequestLogger
): Promise<void> {
    log.debug('Making XML streaming request (experimental)');

    const stream = await openai.chat.completions.create({
        ...openaiRequest,
        stream: true,
    } as OpenAI.ChatCompletionCreateParamsStreaming);

    await streamXmlOpenAIToAnthropic(stream as any, reply, originalModel, provider);
    log.debug('XML streaming completed');
}

/**
 * Handle errors and send appropriate response
 */
function handleError(
    error: Error,
    reply: FastifyReply,
    log: RequestLogger,
    context?: { requestId: string; provider: string; modelName: string; streaming: boolean }
): void {
    let statusCode = 500;

    // Try to extract status code from OpenAI error
    if ('status' in error) {
        statusCode = (error as any).status;
    }

    log.error('Request failed', error, { statusCode });

    // Record error to file if context is available
    if (context) {
        recordError(error, context);
    }

    const errorResponse = createErrorResponse(error, statusCode);
    reply.code(errorResponse.status).send({ error: errorResponse.error });
}
