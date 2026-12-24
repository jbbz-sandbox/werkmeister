import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductPage {
  items: Product[];
  nextPage: number | null;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

@Controller('products')
export class ProductsController {
  private readonly products: Product[] = [];

  @Get()
  findAll(@Query('limit') limitParam?: string, @Query('offset') offsetParam?: string): ProductPage {
    const limit = clampLimit(limitParam);
    const offset = clampOffset(offsetParam);

    const items = this.products.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    // "nextPage" is the offset to pass back in on the next request, matching
    // the client's existing limit/offset pagination rather than a page number.
    const nextPage = nextOffset < this.products.length ? nextOffset : null;

    return { items, nextPage };
  }
}

function clampLimit(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }
  return Math.min(parsed, MAX_LIMIT);
}

function clampOffset(raw: string | undefined): number {
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}
