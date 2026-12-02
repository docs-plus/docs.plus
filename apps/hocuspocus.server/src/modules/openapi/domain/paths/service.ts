import { PUSH_PROMPT_OUTCOMES, PUSH_PROMPT_PLATFORMS } from '../../../../lib/metrics'
import type { OpenApiPaths } from '../../types'
import { rateLimitedRef } from '../components'

export const servicePaths: OpenApiPaths = {
  '/': {
    get: {
      operationId: 'getRoot',
      summary: 'Liveness ping',
      tags: ['Service'],
      security: [{}],
      responses: {
        '200': {
          description: 'Static greeting.',
          content: {
            'application/json': {
              schema: { type: 'object', properties: { message: { type: 'string' } } }
            }
          }
        },
        '429': rateLimitedRef
      }
    }
  },
  '/metrics': {
    get: {
      operationId: 'getMetrics',
      summary: 'Prometheus exposition',
      description:
        'Internal only — Traefik routes just `/api` and `/health`, so this is unreachable from the public edge.',
      tags: ['Service'],
      security: [{}],
      responses: {
        '200': {
          description: 'Prometheus text format.',
          content: { 'text/plain': { schema: { type: 'string' } } }
        },
        '429': rateLimitedRef
      }
    }
  },
  '/api/metrics/push-outcome': {
    post: {
      operationId: 'recordPushPromptOutcome',
      summary: 'Record an aggregate push permission prompt outcome',
      description:
        'Increments the local `push_prompt_outcomes_total{outcome,platform}` Prometheus counter. Strict enums only — no user ID, document ID, or content is recorded.',
      tags: ['Service'],
      security: [{ supabaseUserToken: [] }],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                outcome: { type: 'string', enum: [...PUSH_PROMPT_OUTCOMES] },
                platform: { type: 'string', enum: [...PUSH_PROMPT_PLATFORMS] }
              },
              required: ['outcome', 'platform']
            }
          }
        }
      },
      responses: {
        '204': { description: 'Counter incremented.' },
        '400': { $ref: '#/components/responses/ValidationError' },
        '401': { $ref: '#/components/responses/Unauthorized' },
        '403': { $ref: '#/components/responses/Forbidden' },
        '429': rateLimitedRef,
        '503': { $ref: '#/components/responses/ServiceUnavailable' }
      }
    }
  },
  '/openapi.json': {
    get: {
      operationId: 'getOpenApiDocument',
      summary: 'This document',
      tags: ['Service'],
      security: [{}],
      responses: {
        '200': {
          description: 'The OpenAPI 3.1 document.',
          content: { 'application/json': { schema: { type: 'object' } } }
        },
        '429': rateLimitedRef
      }
    }
  },
  '/docs': {
    get: {
      operationId: 'getSwaggerUi',
      summary: 'Swagger UI',
      description:
        'Renders this document. Assets load from a pinned CDN with subresource integrity.',
      tags: ['Service'],
      security: [{}],
      responses: {
        '200': {
          description: 'The Swagger UI page.',
          content: { 'text/html': { schema: { type: 'string' } } }
        },
        '429': rateLimitedRef
      }
    }
  }
}
