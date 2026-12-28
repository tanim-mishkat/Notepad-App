import { useCallback, useEffect, useRef } from 'react';
import { useLocation } from 'wouter';
import type { Item, NewItem } from '../db';
import { useSingleFlight } from '../ui/useSingleFlight';
import { create, itemHref } from './actions';

/** Opens the item a task produces, unless the user has moved on meanwhile. */
export function useOpenWhenReady() {
  const [, navigate] = useLocation();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return useCallback(
    async (task: Promise<Item | undefined>) => {
      const from = window.location.pathname;
      const item = await task;
      if (item && mounted.current && window.location.pathname === from) navigate(itemHref(item));
    },
    [navigate],
  );
}

/** Creates an item and opens it, once per tap. */
export function useNewItem() {
  const open = useOpenWhenReady();
  const once = useSingleFlight();
  return useCallback((input: NewItem) => once(() => open(create(input))), [once, open]);
}
