import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileParserService } from 'src/core/adapters/FileParserService';

// .xlsx mínimo: encabezados con espacios/mayúsculas, teléfono numérico,
// una fila vacía y un teléfono guardado como texto.
const XLSX_BASE64 =
  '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';

const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function service(maxRows?: number) {
  const config = {
    get: () => maxRows,
  } as unknown as ConfigService;
  return new FileParserService(config);
}

describe('FileParserService', () => {
  it('lee un .xlsx: normaliza encabezados, conserva teléfonos y omite filas vacías', async () => {
    const result = await service().parse(
      Buffer.from(XLSX_BASE64, 'base64'),
      XLSX_MIME,
      'contactos.xlsx',
    );

    expect(result.headers).toEqual(['address', 'channel', 'name']);
    expect(result.totalRows).toBe(2);
    expect(result.rows[0]).toEqual({
      address: '573001112233',
      channel: 'whatsapp',
      name: 'Ana',
    });
    expect(result.rows[1].address).toBe('573009998877');
  });

  it('rechaza el formato .xls antiguo con un mensaje claro', async () => {
    await expect(
      service().parse(
        Buffer.from('no-es-un-zip'),
        'application/vnd.ms-excel',
        'viejo.xls',
      ),
    ).rejects.toThrow(/\.xls/);
  });

  it('rechaza un .xlsx corrupto sin filtrar el error interno', async () => {
    await expect(
      service().parse(Buffer.from('basura'), XLSX_MIME, 'roto.xlsx'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('aplica el límite de filas', async () => {
    await expect(
      service(1).parse(
        Buffer.from(XLSX_BASE64, 'base64'),
        XLSX_MIME,
        'contactos.xlsx',
      ),
    ).rejects.toThrow(/supera el límite/);
  });

  it('sigue leyendo CSV', async () => {
    const result = await service().parse(
      Buffer.from('Address,Channel\n573001112233,whatsapp\n'),
      'text/csv',
      'c.csv',
    );
    expect(result.rows).toEqual([
      { address: '573001112233', channel: 'whatsapp' },
    ]);
  });
});
