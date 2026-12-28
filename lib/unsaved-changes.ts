import { useEffect } from 'react';

/** SC-016as (#1131): the browser asks before a refresh or closing the tab, only while `unsaved` is true. */
export function useUnsavedChangesWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    // The browser shows its own question; returnValue is for browsers that ignore preventDefault here.
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
}
