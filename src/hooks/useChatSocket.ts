import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CLIENT_PING_INTERVAL_MS,
  ROOM_QUERY_PARAM,
  SYSTEM_ROOM_HANDLE,
  WS_PATH,
} from '../../shared/protocol';
import { createMachine, emptySnapshot } from '../lib/socket-machine';
import type { Credentials, MachineCommand, MachineEvent, MachineSnapshot } from '../lib/socket-machine';

export interface ChatController {
  snapshot: MachineSnapshot;
  sendText: (text: string) => void;
}

export function roomFromLocation(search: string): string {
  const handle = new URLSearchParams(search).get(ROOM_QUERY_PARAM);
  return handle === null || handle.length === 0 ? SYSTEM_ROOM_HANDLE : handle;
}

function socketUrl(room: string): string {
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const query = new URLSearchParams({ [ROOM_QUERY_PARAM]: room }).toString();
  return `${scheme}//${window.location.host}${WS_PATH}?${query}`;
}

export function newClientMsgId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function useChatSocket(
  credentials: Credentials | null,
  generation = 0,
  room = roomFromLocation(typeof window === 'undefined' ? '' : window.location.search),
): ChatController {
  const [snapshot, setSnapshot] = useState<MachineSnapshot>(emptySnapshot);
  const dispatchRef = useRef<((event: MachineEvent) => void) | null>(null);
  const tempId = credentials?.tempId;
  const name = credentials?.name;

  useEffect(() => {
    if (tempId === undefined || name === undefined) {
      return;
    }

    const machine = createMachine({
      credentials: { tempId, name },
      now: Date.now,
      random: Math.random,
    });

    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    function openSocket(): void {
      const next = new WebSocket(socketUrl(room));
      socket = next;
      next.onopen = () => dispatch({ kind: 'socket_open' });
      next.onclose = () => {
        if (socket === next) {
          socket = null;
          dispatch({ kind: 'socket_closed' });
        }
      };
      next.onerror = () => {
        dispatch({ kind: 'socket_closed' });
      };
      next.onmessage = (event: MessageEvent<string>) => {
        dispatch({ kind: 'frame_raw', raw: event.data });
      };
    }

    function run(commands: MachineCommand[]): void {
      for (const command of commands) {
        if (command.kind === 'open_socket') {
          openSocket();
          continue;
        }
        if (command.kind === 'send') {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(command.payload);
          }
          continue;
        }
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
        }
        retryTimer = setTimeout(() => {
          retryTimer = null;
          dispatch({ kind: 'retry_now' });
        }, command.delayMs);
      }
    }

    function dispatch(event: MachineEvent): void {
      if (disposed) {
        return;
      }
      const commands = machine.dispatch(event);
      setSnapshot(machine.snapshot());
      run(commands);
    }

    dispatchRef.current = dispatch;
    setSnapshot(machine.snapshot());
    dispatch({ kind: 'start' });

    const pingTimer = setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'ping', sentAt: Date.now() }));
      }
    }, CLIENT_PING_INTERVAL_MS);

    return () => {
      disposed = true;
      dispatchRef.current = null;
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
      }
      clearInterval(pingTimer);
      socket?.close();
      socket = null;
    };
  }, [tempId, name, generation, room]);

  const sendText = useCallback((text: string): void => {
    dispatchRef.current?.({ kind: 'local_send', clientMsgId: newClientMsgId(), text });
  }, []);

  return { snapshot, sendText };
}
