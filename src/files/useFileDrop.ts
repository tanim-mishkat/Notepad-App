import { useEffect } from 'react';
import { importInto } from './actions';

const isFileDrag = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');

/** Stops the browser from opening a file dropped outside a drop target. */
export function useFileDropGuard() {
  useEffect(() => {
    const block = (event: DragEvent) => {
      if (isFileDrag(event)) event.preventDefault();
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);
}

/** Dropping files anywhere on the window imports them into the folder. Needs the guard. */
export function useFileDrop(parentId: string | null) {
  useEffect(() => {
    const drop = (event: DragEvent) => {
      if (isFileDrag(event)) void importInto([...event.dataTransfer!.files], parentId);
    };
    window.addEventListener('drop', drop);
    return () => window.removeEventListener('drop', drop);
  }, [parentId]);
}
