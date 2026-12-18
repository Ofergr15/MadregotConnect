import type { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';
import { outboundCall, type OutboundMeta } from './gateway';

/**
 * Garmin side of the outbound gateway (observe only). Garmin limits by source IP, so every call
 * from this app — login, sync, push, wellness, LiveTrack reads — is one budget; this is where
 * they are all counted. See ./gateway.ts for what is logged.
 */
export type GarminCallMeta = Omit<OutboundMeta, 'provider'>;

export function garminCall<T>(meta: GarminCallMeta, fn: () => Promise<T>): Promise<T> {
  return outboundCall({ ...meta, provider: 'garmin' }, fn);
}

/** The two verbs the SSO login uses. */
export type GarminSsoHttp = {
  get(url: string, config?: AxiosRequestConfig): Promise<AxiosResponse>;
  post(url: string, data?: unknown, config?: AxiosRequestConfig): Promise<AxiosResponse>;
};

/**
 * An axios instance whose get/post each go through the gateway — same instance, same arguments,
 * same interceptors; one line per request with the URL's path as the endpoint.
 */
export function garminAxios(client: AxiosInstance, op: string): GarminSsoHttp {
  // Arguments forwarded as received (no padded `undefined`s), so the instance sees the same call.
  return {
    get: (...args: Parameters<GarminSsoHttp['get']>) => garminCall({ op, endpoint: args[0] }, () => client.get(...args)),
    post: (...args: Parameters<GarminSsoHttp['post']>) => garminCall({ op, endpoint: args[0] }, () => client.post(...args)),
  };
}

/** The unauthenticated reachability ping in the admin move checks (lib/move/checks.ts). */
export function garminReachabilityFetch(init: RequestInit): Promise<Response> {
  const url = 'https://connect.garmin.com/';
  return garminCall({ op: 'reachability', endpoint: url }, () => fetch(url, init));
}
