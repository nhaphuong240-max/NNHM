import { HttpException, NotFoundException } from '@nestjs/common';
import { ESIGN_API_PUBLIC_BASE_URL_ENV, ESIGN_DOWNLOAD_TTL_MS_ENV } from './esign-multi-party';
import {
  EsignDownloadTicketService,
  hashDownloadTicket,
  publicApiDownloadBase,
} from './esign-download-ticket.service';

describe('esign download tickets', () => {
  function harness(opts: { ttl?: string; apiBase?: string } = {}) {
    const saved: Array<{
      tenantId: string;
      ticketHash: string;
      documentId: string;
      expiresAt: Date;
      consumedAt: Date | null;
    }> = [];
    const openDownloadStream = jest.fn(async (tenantId: string) => ({
      stream: { readable: true },
      row: { mimeType: 'text/plain', fileName: 'signed.txt', tenantId },
    }));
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
      { openDownloadStream } as never,
      {
        get: (key: string) => {
          if (key === ESIGN_DOWNLOAD_TTL_MS_ENV) return opts.ttl;
          if (key === ESIGN_API_PUBLIC_BASE_URL_ENV) return opts.apiBase ?? 'https://api.example.test';
          return undefined;
        },
      } as never,
    );
    return { svc, saved, openDownloadStream };
  }

  it('does not mint a URL when TTL is empty', async () => {
    const { svc } = harness({ ttl: '' });
    await expect(
      svc.issuePublicUrl({ tenantId: 'ten_b', documentId: 'doc_1', signerId: 'ssgn_1', contractId: 'ctr_b' }),
    ).resolves.toBeNull();
  });

  it('does not mint a URL when the API public base URL is empty', async () => {
    const { svc } = harness({ ttl: '60000', apiBase: '' });
    await expect(
      svc.issuePublicUrl({ tenantId: 'ten_b', documentId: 'doc_1', signerId: 'ssgn_1', contractId: 'ctr_b' }),
    ).resolves.toBeNull();
  });

  it('does not build download URLs from the web signing origin', () => {
    expect(publicApiDownloadBase('https://app.example.test/buyer/esign')).toBe(
      'https://app.example.test/buyer/esign/api/v1',
    );
    expect(publicApiDownloadBase('https://api.example.test')).toBe('https://api.example.test/api/v1');
    expect(publicApiDownloadBase('https://api.example.test/api/v1')).toBe('https://api.example.test/api/v1');
    expect(publicApiDownloadBase('')).toBeNull();
  });

  it('410s an expired ticket and rejects a second use without a tenant header', async () => {
    const { svc, saved, openDownloadStream } = harness({ ttl: '60000', apiBase: 'https://api.example.test' });
    const url = await svc.issuePublicUrl({
      tenantId: 'ten_b',
      documentId: 'doc_1',
      signerId: 'ssgn_1',
      contractId: 'ctr_b',
    });
    expect(url).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/esign-downloads\/[0-9a-f]{64}$/);
    const ticket = url!.split('/').pop()!;
    expect(saved[0]?.ticketHash).toBe(hashDownloadTicket(ticket));
    expect(JSON.stringify(saved)).not.toContain(ticket);

    await expect(svc.open(ticket)).resolves.toMatchObject({ row: { fileName: 'signed.txt' } });
    expect(openDownloadStream).toHaveBeenCalledWith('ten_b', 'doc_1');
    const reused = await svc.open(ticket).catch((error: unknown) => error);
    expect(reused).toBeInstanceOf(HttpException);
    expect((reused as HttpException).getStatus()).toBe(410);

    saved[0]!.consumedAt = null;
    saved[0]!.expiresAt = new Date(Date.now() - 1);
    const expired = await svc.open(ticket).catch((error: unknown) => error);
    expect((expired as HttpException).getStatus()).toBe(410);

    await expect(svc.open('aa'.repeat(32))).rejects.toBeInstanceOf(NotFoundException);
  });
});
