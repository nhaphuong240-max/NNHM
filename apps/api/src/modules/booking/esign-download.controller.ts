import { Controller, Get, Header, Param, Res, StreamableFile } from '@nestjs/common';
import type { Readable } from 'stream';
import type { Response } from 'express';
import { Public } from '../identity/decorators/public.decorator';
import { EsignDownloadTicketService } from './esign-download-ticket.service';

/** ASCII filename= plus RFC 5987 filename*; quotes and CR/LF cannot break the header. */
export function contentDispositionAttachment(fileName: string): string {
  const raw = (fileName ?? '').replace(/[\r\n]/g, '').trim() || 'document';
  const ascii = raw.replace(/["\\]/g, '_').replace(/[^\x20-\x7E]/g, '_').slice(0, 180);
  const encoded = encodeURIComponent(raw).slice(0, 900);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

@Public()
@Controller('esign-downloads')
export class EsignDownloadController {
  constructor(private readonly downloads: EsignDownloadTicketService) {}

  @Get(':ticket')
  @Header('Referrer-Policy', 'no-referrer')
  async download(@Param('ticket') ticket: string, @Res({ passthrough: true }) res: Response) {
    const { stream, row } = await this.downloads.open(ticket);
    res.set({
      'Content-Type': row.mimeType,
      'Content-Disposition': contentDispositionAttachment(row.fileName),
      'Referrer-Policy': 'no-referrer',
    });
    return new StreamableFile(stream as Readable);
  }
}
