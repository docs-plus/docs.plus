// ***********************************************************
// Support file — loaded automatically before test files.
// ***********************************************************

import '@cypress/code-coverage/support'
import 'cypress-real-events'
import './commands'
import './editor/markdownCommands'
import './editor/selectionCommands'
import './chatroom'

// Floating UI autoUpdate and Virtuoso can emit Chromium's benign ResizeObserver
// loop notification during synchronous layout transitions (e.g. popover accordions).
Cypress.on('uncaught:exception', (error) => {
  if (
    error.message.includes('ResizeObserver loop completed with undelivered notifications.') ||
    error.message.includes('ResizeObserver loop limit exceeded')
  ) {
    return false
  }
})
