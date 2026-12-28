import { create } from 'zustand';

export interface ToastAction {
  label: string;
  run: () => void;
}

interface ToastState {
  current: { id: number; message: string; action?: ToastAction } | null;
}

export const useToast = create<ToastState>(() => ({ current: null }));

let lastId = 0;

export const toast = (message: string, action?: ToastAction) =>
  useToast.setState({ current: { id: ++lastId, message, action } });

export const dismissToast = () => useToast.setState({ current: null });
