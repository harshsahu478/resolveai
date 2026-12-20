import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Testing Library only unmounts between tests on its own when the test runner has global hooks;
// this project imports Vitest's functions explicitly, so it is done here.
afterEach(() => {
  cleanup()
})
