// Copyright © 2026, SAS Institute Inc., Cary, NC, USA.  All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { useCallback, useEffect, useRef, type RefObject } from 'react';

const lost = () => !document.activeElement || document.activeElement === document.body;

/**
 * For a control that is disabled while its own action runs, which drops the
 * focus: call the result when the action is started or done, and the control
 * gets the focus back once it is enabled, unless the user has moved on.
 */
export function useRefocus(ref: RefObject<HTMLElement>, disabled: boolean): () => void {
  const wanted = useRef(false);
  // After every render: the request and the re-enabling can come in either order.
  useEffect(() => {
    if (!wanted.current || disabled) return;
    wanted.current = false;
    if (lost()) ref.current?.focus();
  });
  return useCallback(() => {
    wanted.current = true;
  }, []);
}

/** When an inline form closes with the focus in it, the button that opened it gets the focus. */
export function useFocusAfterClose(open: boolean, buttonId: string): void {
  const was = useRef(open);
  useEffect(() => {
    if (was.current && !open && lost()) document.getElementById(buttonId)?.focus();
    was.current = open;
  }, [open, buttonId]);
}

/**
 * For an action whose button goes away when it is done: call the result
 * together with the state change that removes the button, and `target` gets
 * the focus as soon as it is there, unless the user has moved on.
 */
export function useFocusWhenShown(target: () => HTMLElement | null | undefined): () => void {
  const wanted = useRef(false);
  // After every render: what replaces the button may still be loading.
  useEffect(() => {
    if (!wanted.current) return;
    const el = lost() ? target() : null;
    if (lost() && !el) return;
    wanted.current = false;
    el?.focus({ preventScroll: true });
  });
  return useCallback(() => {
    wanted.current = true;
  }, []);
}
