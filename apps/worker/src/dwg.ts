import { PermanentJobError } from './jobs';

/**
 * DWG is a closed format: conversion runs behind this boundary in a separate
 * service (e.g. a container wrapping LibreDWG or a licensed converter), so no
 * proprietary code ships in this repository. The service speaks a tiny HTTP
 * contract:  POST {url}/dwg-to-dxf (body: DWG bytes) → DXF text
 *            POST {url}/dxf-to-dwg?version=AC1032 (body: DXF text) → DWG bytes
 */
export interface DwgConverter {
  toDxf(dwg: Uint8Array): Promise<string>;
  fromDxf(dxf: string, version?: string): Promise<Uint8Array>;
}

export class HttpDwgConverter implements DwgConverter {
  constructor(private baseUrl: string, private timeoutMs = 120_000) {}
  private async call(path: string, body: Uint8Array | string, type: string): Promise<Response> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}${path}`, {
      method: 'POST', body, headers: { 'content-type': type }, signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (res.status >= 400 && res.status < 500) throw new PermanentJobError(`DWG converter rejected the file (${res.status}): ${(await res.text()).slice(0, 200)}`);
    if (!res.ok) throw new Error(`DWG converter error ${res.status}`);
    return res;
  }
  async toDxf(dwg: Uint8Array) { return (await this.call('/dwg-to-dxf', dwg, 'application/acad')).text(); }
  async fromDxf(dxf: string, version = 'AC1032') { return new Uint8Array(await (await this.call(`/dxf-to-dwg?version=${encodeURIComponent(version)}`, dxf, 'application/dxf')).arrayBuffer()); }
}

export const dwgNotConfigured = () =>
  new PermanentJobError('DWG conversion is not enabled on this server. Save the drawing as DXF and import that instead.');
