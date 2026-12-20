import { useEffect } from 'react'

/** Gives each page its own title, which is what a screen reader announces on navigation. */
export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = `${title} · ResolveAI`
  }, [title])
}
