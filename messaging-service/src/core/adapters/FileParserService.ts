import { Injectable, BadRequestException } from '@nestjs/common';
import { readSheet } from 'read-excel-file/node';
import * as Papa from 'papaparse';
import { ConfigService } from '@nestjs/config';
import { valueToText } from 'src/shared/utils/nested-value.util';

export interface FileParseResult {
  rows: Record<string, unknown>[];
  totalRows: number;
  headers: string[];
  errors: Array<{ row: number; message: string }>;
}

/**
 * Las celdas llegan tipadas (número, fecha, booleano). Los teléfonos suelen ser
 * numéricos: se convierten sin notación científica ni separadores.
 */
function cellToText(cell: unknown): string {
  if (cell === null || cell === undefined) return '';
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  if (typeof cell === 'number') {
    return Number.isInteger(cell) && Math.abs(cell) < 1e21
      ? BigInt(cell).toString()
      : String(cell);
  }
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  return typeof cell === 'string' ? cell.trim() : '';
}

const REQUIRED_COLUMNS = ['address', 'channel'];
const DEFAULT_MAX_ROWS = 5000;

@Injectable()
export class FileParserService {
  constructor(private readonly config: ConfigService) {}

  async parse(
    buffer: Buffer,
    mimetype: string,
    originalName: string,
  ): Promise<FileParseResult> {
    const extension = originalName.split('.').pop()?.toLocaleLowerCase();

    let result: FileParseResult;

    if (
      mimetype === 'text/csv' ||
      mimetype === 'application/csv' ||
      extension === 'csv'
    ) {
      result = this.parseCsv(buffer);
    } else if (
      mimetype ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mimetype === 'application/vnd.ms-excel' ||
      extension === 'xlsx' ||
      extension === 'xls'
    ) {
      result = await this.parseExcel(buffer, extension);
    } else {
      throw new BadRequestException(
        `Formato no soportado: ${mimetype}. Usa CSV o Excel (.xlsx)`,
      );
    }

    this.validateRowCount(result.totalRows);
    return result;
  }

  rowsToPayloads(
    rows: Record<string, unknown>[],
    templateId: string,
    extraVariables: Record<string, unknown>,
    scheduledAt: string,
    priority?: 'low' | 'normal' | 'high',
    connectionId?: string,
  ): unknown[] {
    return rows.map((row) => {
      const { address, channel, name, ...templateVariables } = row;

      return {
        recipient: {
          channel: valueToText(channel).toUpperCase(),
          address: valueToText(address),
          ...(name ? { name: valueToText(name) } : {}),
        },
        template: { id: templateId },
        connectionId,
        variables: {
          ...templateVariables,
          ...extraVariables,
        },
        options: {
          ...(scheduledAt && { scheduledAt }),
          ...(priority && { priority }),
        },
      };
    });
  }

  private parseCsv(buffer: Buffer): FileParseResult {
    const text = buffer.toString('utf-8');

    const result = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim().toLocaleLowerCase(),
      transform: (value) => value.trim(),
    });

    this.validateHeaders(result.meta.fields ?? []);
    const errors: Array<{ row: number; message: string }> = result.errors.map(
      (e) => ({ row: e.row ?? 0, message: e.message }),
    );

    return {
      rows: result.data,
      totalRows: result.data.length,
      headers: result.meta.fields ?? [],
      errors,
    };
  }

  private async parseExcel(
    buffer: Buffer,
    extension: string | undefined,
  ): Promise<FileParseResult> {
    let sheet: unknown[][];
    try {
      sheet = await readSheet(buffer);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === 'XLS_FILE_NOT_SUPPORTED' || extension === 'xls') {
        throw new BadRequestException(
          'El formato Excel antiguo (.xls) no es compatible. ' +
            'Guarda el archivo como .xlsx o CSV y vuelve a subirlo.',
        );
      }
      throw new BadRequestException(
        'No se pudo leer el archivo Excel. Verifica que sea un .xlsx válido.',
      );
    }

    if (sheet.length === 0) {
      throw new BadRequestException('El archivo Excel no tiene datos.');
    }

    const headers = sheet[0].map((h) => cellToText(h).trim().toLowerCase());
    this.validateHeaders(headers);

    const rows: Record<string, unknown>[] = [];
    for (const cells of sheet.slice(1)) {
      const row: Record<string, unknown> = {};
      headers.forEach((header, i) => {
        if (header) row[header] = cellToText(cells[i]);
      });
      // Misma regla que el CSV: se omiten las filas totalmente vacías.
      if (Object.values(row).some((v) => v !== '')) rows.push(row);
    }

    return { rows, totalRows: rows.length, headers, errors: [] };
  }

  private validateHeaders(headers: string[]): void {
    const missing = REQUIRED_COLUMNS.filter(
      (required) => !headers.includes(required),
    );

    if (missing.length > 0) {
      throw new BadRequestException(
        `El archivo debe tener las columnas: ${REQUIRED_COLUMNS.join(', ')}. ` +
          `Faltan: ${missing.join(', ')}`,
      );
    }
  }

  private validateRowCount(rowCount: number): void {
    const maxRows =
      this.config.get<number>('messaging.maxFileUploadRows') ??
      DEFAULT_MAX_ROWS;

    if (rowCount > maxRows) {
      throw new BadRequestException(
        `El archivo contiene ${rowCount} filas, supera el límite de ${maxRows} ` +
          'por carga. Dividí el archivo en lotes más pequeños.',
      );
    }
  }
}
