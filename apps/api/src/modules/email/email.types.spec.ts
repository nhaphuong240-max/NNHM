import { EMAIL_TEMPLATE_COPY, EMAIL_TEMPLATES } from './email.types';

function render(copy: string, params: Record<string, string>): string {
  return copy.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => params[key] ?? '');
}

describe('email completion templates', () => {
  it('omits Download when there is no document URL', () => {
    const body = render(EMAIL_TEMPLATE_COPY[EMAIL_TEMPLATES.COMPLETION], { buyer_name: 'Thu' });
    expect(body).toContain('Thu');
    expect(body).not.toMatch(/Download:/i);
    expect(body).not.toContain('{{documentUrl}}');
  });

  it('includes Download when a document URL is present', () => {
    const body = render(EMAIL_TEMPLATE_COPY[EMAIL_TEMPLATES.COMPLETION_DOWNLOAD], {
      buyer_name: 'Thu',
      documentUrl: 'https://api.example.test/api/v1/esign-downloads/ab',
    });
    expect(body).toMatch(/Download:/);
    expect(body).toContain('https://api.example.test/api/v1/esign-downloads/ab');
  });
});
