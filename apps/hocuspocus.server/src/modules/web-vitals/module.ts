import { createRouter } from './http/router'
import type { InitDeps, InitResult } from './types'

export const init = (deps: InitDeps): InitResult => ({
  router: createRouter(deps)
})
