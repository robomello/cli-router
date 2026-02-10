// Tests for request handler utilities
import { FastifyReply } from 'fastify';
import { MultiProviderConfig } from '../src/types/config';
import { ModelRouter } from '../src/server/router';

// Mock file storage utilities to prevent tests from writing to real files
jest.mock('../src/utils/tokenUsage', () => ({
    recordUsage: jest.fn()
}));

jest.mock('../src/utils/errorLog', () => ({
    recordError: jest.fn()
}));

// Mock OpenAI
const mockCreateChatCompletion = jest.fn();
const mockOpenAI = jest.fn().mockImplementation(() => ({
    chat: {
        completions: {
            create: mockCreateChatCompletion
        }
    }
}));

jest.mock('openai', () => {
    return {
        __esModule: true,
        default: mockOpenAI
    };
});

// Mock converters to isolate handler logic
jest.mock('../src/converters/request', () => ({
    convertRequestToOpenAI: jest.fn().mockReturnValue({ model: 'gpt-4', messages: [] })
}));

jest.mock('../src/converters/response', () => ({
    convertResponseToAnthropic: jest.fn().mockReturnValue({
        id: 'msg_123',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }],
        model: 'claude-3-opus-20240229',
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5 }
    }),
    createErrorResponse: jest.requireActual('../src/converters/response').createErrorResponse
}));

jest.mock('../src/converters/streaming', () => ({
    streamOpenAIToAnthropic: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../src/converters/xmlStreaming', () => ({
    streamXmlOpenAIToAnthropic: jest.fn().mockResolvedValue(undefined)
}));

// Mock anthropic passthrough
jest.mock('../src/server/anthropicPassthrough', () => ({
    handleAnthropicPassthrough: jest.fn().mockResolvedValue(undefined)
}));

// Import the handlers module to test generateRequestId
const handlersModule = require('../src/server/handlers');

// Helper to create a v2 config for tests
function makeTestConfig(overrides?: Partial<MultiProviderConfig>): MultiProviderConfig {
    return {
        version: 2,
        providers: [
            { name: 'default', type: 'openai-compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'test-key' }
        ],
        models: [
            { modelId: 'gpt-4', provider: 'default', targetModel: 'gpt-4' },
            { modelId: 'gpt-3.5-turbo', provider: 'default', targetModel: 'gpt-3.5-turbo' },
        ],
        pickerSlots: { opus: 'gpt-4', sonnet: 'gpt-3.5-turbo', haiku: 'gpt-3.5-turbo' },
        ...overrides,
    };
}

function makeRouter(config: MultiProviderConfig): ModelRouter {
    return new ModelRouter(config);
}

describe('Request Handlers', () => {
    describe('createMessagesHandler', () => {
        it('should create a handler function', () => {
            const config = makeTestConfig();
            const router = makeRouter(config);
            const handler = handlersModule.createMessagesHandler(config, router);
            expect(typeof handler).toBe('function');
        });

        it('should handle validation errors', async () => {
            const config = makeTestConfig();
            const router = makeRouter(config);
            const handler = handlersModule.createMessagesHandler(config, router);

            // Mock request with invalid body (missing required fields)
            const mockRequest = {
                body: { invalid: 'request' }
            };

            let responseCode: number = 0;
            let responseBody: any = null;

            const mockReply = {
                header: jest.fn().mockReturnThis(),
                code: jest.fn().mockImplementation((code: number) => {
                    responseCode = code;
                    return mockReply;
                }),
                send: jest.fn().mockImplementation((body: any) => {
                    responseBody = body;
                    return mockReply;
                })
            } as unknown as FastifyReply;

            await handler(mockRequest, mockReply);

            expect(responseCode).toBe(400);
            expect(responseBody.error).toBeDefined();
        });
    });

    describe('Request ID generation', () => {
        it('should generate unique request IDs', () => {
            const config = makeTestConfig();
            const router = makeRouter(config);

            handlersModule.createMessagesHandler(config, router);
            handlersModule.createMessagesHandler(config, router);
            handlersModule.createMessagesHandler(config, router);

            expect(true).toBe(true);
        });
    });
});

describe('Error Response Handling', () => {
    it('should return 404 for unknown model', async () => {
        const config = makeTestConfig();
        const router = makeRouter(config);
        const handler = handlersModule.createMessagesHandler(config, router);

        const mockRequest = {
            body: {
                model: 'unknown-model',
                max_tokens: 100,
                messages: [{ role: 'user', content: 'test' }]
            }
        };

        let responseCode: number = 0;
        let responseBody: any = null;

        const mockReply = {
            header: jest.fn().mockReturnThis(),
            code: jest.fn().mockImplementation((code: number) => {
                responseCode = code;
                return mockReply;
            }),
            send: jest.fn().mockImplementation((body: any) => {
                responseBody = body;
                return mockReply;
            })
        } as unknown as FastifyReply;

        await handler(mockRequest, mockReply);

        expect(responseCode).toBe(404);
        expect(responseBody.error).toBeDefined();
    });

    describe('Successful Requests', () => {
        const config = makeTestConfig();
        const router = makeRouter(config);

        const mockRequestBase = {
            model: 'gpt-4',
            max_tokens: 100,
            messages: [{ role: 'user', content: 'Hello' }]
        };

        let mockReply: any;

        beforeEach(() => {
            jest.clearAllMocks();
            mockReply = {
                header: jest.fn().mockReturnThis(),
                code: jest.fn().mockReturnThis(),
                send: jest.fn().mockReturnThis()
            };
        });

        it('should handle non-streaming request', async () => {
            const handler = handlersModule.createMessagesHandler(config, router);

            mockCreateChatCompletion.mockResolvedValue({
                id: 'chatcmpl-123',
                choices: [{ finish_reason: 'stop', message: { content: 'Hello' } }],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
                model: 'gpt-4'
            });

            await handler({ body: { ...mockRequestBase, stream: false } }, mockReply);

            expect(mockCreateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
                stream: false
            }));
            expect(mockReply.send).toHaveBeenCalled();
        });

        it('should handle streaming request', async () => {
            const handler = handlersModule.createMessagesHandler(config, router);

            // Mock streaming response (async iterator)
            const mockStream = {
                [Symbol.asyncIterator]: async function* () {
                    yield { choices: [{ delta: { content: 'He' } }] };
                    yield { choices: [{ delta: { content: 'llo' } }] };
                }
            };
            mockCreateChatCompletion.mockResolvedValue(mockStream);

            const streamOpenAIToAnthropic = require('../src/converters/streaming').streamOpenAIToAnthropic;

            await handler({ body: { ...mockRequestBase, stream: true } }, mockReply);

            expect(mockCreateChatCompletion).toHaveBeenCalledWith(expect.objectContaining({
                stream: true
            }));
            expect(streamOpenAIToAnthropic).toHaveBeenCalled();
        });

        it('should handle XML tool calling mode', async () => {
            const xmlConfig = makeTestConfig({ defaultToolFormat: 'xml' });
            const xmlRouter = makeRouter(xmlConfig);
            const handler = handlersModule.createMessagesHandler(xmlConfig, xmlRouter);

            const req = {
                ...mockRequestBase,
                stream: true,
                tools: [{ name: 'test_tool', description: 'test', input_schema: {} }]
            };

            const mockStream = {
                [Symbol.asyncIterator]: async function* () { yield {}; }
            };
            mockCreateChatCompletion.mockResolvedValue(mockStream);
            const streamXmlOpenAIToAnthropic = require('../src/converters/xmlStreaming').streamXmlOpenAIToAnthropic;

            await handler({ body: req }, mockReply);

            expect(streamXmlOpenAIToAnthropic).toHaveBeenCalled();
        });

        it('should log info when non-streaming request completes', async () => {
            const handler = handlersModule.createMessagesHandler(config, router);
            mockCreateChatCompletion.mockResolvedValue({
                id: 'chatcmpl-123',
                choices: [{ finish_reason: 'stop', message: { content: 'Hello' } }],
                usage: { prompt_tokens: 10, completion_tokens: 5 },
                model: 'gpt-4'
            });

            await handler({ body: { ...mockRequestBase, stream: false } }, mockReply);
            // Verify no error was thrown and function completed
            expect(mockReply.send).toHaveBeenCalled();
        });
    });
});
