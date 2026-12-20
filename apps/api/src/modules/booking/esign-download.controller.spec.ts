import { HttpException, HttpStatus, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as http from 'http';
import { Readable } from 'stream';
import { ESIGN_API_PUBLIC_BASE_URL_ENV, ESIGN_DOWNLOAD_TTL_MS_ENV } from './esign-multi-party';
import { contentDispositionAttachment, EsignDownloadController } from './esign-download.controller';
import { EsignDownloadTicketService } from './esign-download-ticket.service';

function httpGet(
  server: http.Server,
  path: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      reject(new Error('server has no port'));
      return;
    }
    const req = http.get({ hostname: '127.0.0.1', port: addr.port, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk) => chunks.push(chunk as Buffer));
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
      );
    });
    req.on('error', reject);
  });
}

describe('GET /api/v1/esign-downloads/:ticket', () => {
  it('escapes quotes in Content-Disposition filenames', () => {
    expect(contentDispositionAttachment('a"; filename="evil.pdf')).toContain('filename="a_; filename=_evil.pdf"');
    expect(contentDispositionAttachment('a"; filename="evil.pdf')).not.toMatch(/filename="evil/);
  });

  it('downloads without x-tenant-id, rejects a second use, and 410s expired tickets', async () => {
    const saved: Array<{
      tenantId: string;
      ticketHash: string;
      documentId: string;
      expiresAt: Date;
      consumedAt: Date | null;
    }> = [];
    const svc = new EsignDownloadTicketService(
      {
        save: jest.fn(async (row: (typeof saved)[0]) => {
          saved.push(row);
          return row;
        }),
        findOne: jest.fn(async (optsInner: { where: { ticketHash: string } }) => {
          return saved.find((row) => row.ticketHash === optsInner.where.ticketHash) ?? null;
        }),
        manager: {
          query: jest.fn(async (_sql: string, params: [string]) => {
            const [hash] = params;
            const row = saved.find((item) => item.ticketHash === hash);
            if (!row || row.consumedAt || row.expiresAt.getTime() <= Date.now()) return [];
            row.consumedAt = new Date();
            return [{ document_id: row.documentId, tenant_id: row.tenantId }];
          }),
        },
      } as never,
      {
        openDownloadStream: jest.fn(async () => ({
          stream: Readable.from(Buffer.from('signed-bytes')),
          row: { mimeType: 'text/plain', fileName: 'hop dong";.txt' },
        })),
      } as never,
      {
        get: (key: string) => {
          if (key === ESIGN_DOWNLOAD_TTL_MS_ENV) return '60000';
          if (key === ESIGN_API_PUBLIC_BASE_URL_ENV) return 'https://api.example.test';
          return undefined;
        },
      } as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [EsignDownloadController],
      providers: [{ provide: EsignDownloadTicketService, useValue: svc }],
    }).compile();
    const app: INestApplication = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    await app.init();
    const server = app.getHttpServer() as http.Server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const url = await svc.issuePublicUrl({
        tenantId: 'ten_b',
        documentId: 'doc_1',
        signerId: 'ssgn_1',
        contractId: 'ctr_b',
      });
      const ticket = url!.split('/').pop()!;
      const path = `/api/v1/esign-downloads/${ticket}`;

      const first = await httpGet(server, path);
      expect(first.status).toBe(200);
      expect(first.body.toString()).toBe('signed-bytes');
      expect(first.headers['referrer-policy']).toBe('no-referrer');
      expect(first.headers['content-disposition']).toContain('filename=');
      expect(first.headers['content-disposition']).not.toContain('hop dong";');

      const second = await httpGet(server, path);
      expect(second.status).toBe(410);

      saved[0]!.consumedAt = null;
      saved[0]!.expiresAt = new Date(Date.now() - 1);
      const expiredTicket = (await svc.issuePublicUrl({
        tenantId: 'ten_b',
        documentId: 'doc_1',
        signerId: 'ssgn_2',
        contractId: 'ctr_b',
      }))!.split('/').pop()!;
      saved[1]!.expiresAt = new Date(Date.now() - 1);
      const expired = await httpGet(server, `/api/v1/esign-downloads/${expiredTicket}`);
      expect(expired.status).toBe(410);
    } finally {
      await app.close();
    }
  });

  it('maps gone tickets through Nest HTTP status 410', () => {
    const error = new HttpException({ detail: 'gone' }, HttpStatus.GONE);
    expect(error.getStatus()).toBe(410);
  });
});
