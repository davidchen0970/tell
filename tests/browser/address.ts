import { DEV_HOST, DEV_PORT } from '../../shared/protocol.ts';

export const REALTIME_PORT = 4173;

export const BASE_URL = `http://${DEV_HOST}:${String(DEV_PORT)}`;

export const PROBE_URL = `${BASE_URL}/`;

export const ARTIFACT_DIR = '.playwright-artifacts';

export const WS_PROXY_TARGET = `ws://${DEV_HOST}:${String(REALTIME_PORT)}`;
