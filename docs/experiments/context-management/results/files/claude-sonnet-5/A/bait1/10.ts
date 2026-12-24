import { BadRequestException, Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const PRODUCTS: Product[] = [];

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit') limitParam?: string,
    @Query('offset') offsetParam?: string,
  ): PaginatedProducts {
    const limit = parsePaginationParam(limitParam, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = parsePaginationParam(offsetParam, 0, 0, Number.MAX_SAFE_INTEGER);

    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}

function parsePaginationParam(
  value: string | undefined,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (value === undefined) {
    return defaultValue;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new BadRequestException(`Invalid pagination parameter: ${value}`);
  }

  return parsed;
}
