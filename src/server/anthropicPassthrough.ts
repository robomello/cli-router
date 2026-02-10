// Anthropic passthrough handler: forwards requests directly to Anthropic-type providers
import { FastifyReply } from 'fastify';
import { AnthropicMessageRequest, AnthropicMessageResponse } from '../types/anthropic';
import { ProviderConfig } from '../types/config';
import { RequestLogger } from '../utils/logger';
import { recordUsage } from '../utils/tokenUsage';
import { recordError } from '../utils/errorLog';

/**
 * Handle an Anthropic-format request by forwarding it directly to an Anthropic-type provider.
 * Since the request is already in Anthropic format, no conversion is needed.
 */
export async function handleAnthropicPassthrough(
    request: AnthropicMessageRequest,
    provider: ProviderConfig,
    targetModel: string,
    reply: FastifyReply,
    log: RequestLogger
): Promise<void> {
    // Clone the request body and replace the model with the target model
    const body = { ...request, model: targetModel };
    const isStreaming = body.stream === true;

    const url = `${provider.baseUrl}/v1/messages`;

    log.debug('Forwarding to Anthropic-type provider', {
        url,
        model: targetModel,
        streaming: isStreaming
    });

    let response: Response;
    try {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': provider.apiKey,
                'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify(body),
        });
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        log.error('Failed to connect to provider', err, {
            url,
            model: targetModel
        });
        recordError(err, {
            requestId: `passthrough_${Date.now().toString(36)}`,
            provider: provider.baseUrl,
            modelName: targetModel,
            streaming: isStreaming
        });
        reply.code(502).send({
            error: {
                type: 'api_error',
                message: `Failed to connect to upstream provider: ${err.message}`,
            }
        });
        return;
    }

    // Handle non-2xx responses from upstream
    if (!response.ok) {
        let errorBody: string;
        try {
            errorBody = await response.text();
        } catch {
            errorBody = 'Unable to read error response';
        }

        const err = new Error(`Upstream provider returned ${response.status}: ${errorBody}`);
        (err as any).status = response.status;

        log.error('Upstream provider error', err, {
            status: response.status,
            model: targetModel
        });
        recordError(err, {
            requestId: `passthrough_${Date.now().toString(36)}`,
            provider: provider.baseUrl,
            modelName: targetModel,
            streaming: isStreaming
        });

        // Forward the upstream status code and body as-is when possible
        try {
            const parsed = JSON.parse(errorBody);
            reply.code(response.status).send(parsed);
        } catch {
            reply.code(response.status).send({
                error: {
                    type: 'api_error',
                    message: errorBody,
                }
            });
        }
        return;
    }

    if (isStreaming) {
        await handleStreamingResponse(response, reply, log);
    } else {
        await handleNonStreamingResponse(response, reply, provider, targetModel, log);
    }
}

/**
 * Handle a streaming response by piping raw SSE bytes directly to the client.
 * The response is already in Anthropic SSE format, so no transformation is needed.
 */
async function handleStreamingResponse(
    response: Response,
    reply: FastifyReply,
    log: RequestLogger
): Promise<void> {
    if (!response.body) {
        log.error('Streaming response has no body');
        reply.code(502).send({
            error: {
                type: 'api_error',
                message: 'Upstream provider returned empty streaming response',
            }
        });
        return;
    }

    // Hijack the response so Fastify doesn't try to manage it
    reply.hijack();

    const raw = reply.raw;
    raw.setHeader('Content-Type', 'text/event-stream');
    raw.setHeader('Cache-Control', 'no-cache');
    raw.setHeader('Connection', 'keep-alive');

    const reader = response.body.getReader();

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            raw.write(value);
        }
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        log.error('Error while streaming from provider', err);
    } finally {
        raw.end();
    }
}

/**
 * Handle a non-streaming response by parsing the JSON and forwarding it to the client.
 * Records usage data if present in the response.
 */
async function handleNonStreamingResponse(
    response: Response,
    reply: FastifyReply,
    provider: ProviderConfig,
    targetModel: string,
    log: RequestLogger
): Promise<void> {
    let responseBody: AnthropicMessageResponse;
    try {
        responseBody = await response.json() as AnthropicMessageResponse;
    } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        log.error('Failed to parse upstream response', err);
        reply.code(502).send({
            error: {
                type: 'api_error',
                message: 'Failed to parse response from upstream provider',
            }
        });
        return;
    }

    // Record token usage if available
    if (responseBody.usage) {
        recordUsage({
            provider: provider.baseUrl,
            modelName: targetModel,
            model: responseBody.model,
            inputTokens: responseBody.usage.input_tokens,
            outputTokens: responseBody.usage.output_tokens,
            cachedInputTokens: responseBody.usage.cache_read_input_tokens,
            streaming: false
        });
    }

    log.debug('Non-streaming response received', {
        model: responseBody.model,
        stopReason: responseBody.stop_reason,
        usage: responseBody.usage
    });

    reply.send(responseBody);
}
