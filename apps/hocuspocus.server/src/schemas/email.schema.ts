import { z } from 'zod'

export const emailBounceSchema = z.object({
  email: z.string().email('Invalid email address'),
  bounce_type: z.enum(['hard', 'soft', 'complaint']),
  provider: z.string().max(50).optional(),
  reason: z.string().max(1000).optional()
})

export const validateEmailBody = z.object({ email: z.string() })
