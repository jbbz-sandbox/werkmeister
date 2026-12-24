import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

// Placeholder data source until a real products service/repository exists.
const PRODUCTS: Product[] = [];

const DEFAULT_LIMIT = 20;

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: Product[]; nextPage: number | null } {
    const parsedLimit = Math.max(1, Number(limit) || DEFAULT_LIMIT);
    const parsedOffset = Math.max(0, Number(offset) || 0);

    const items = PRODUCTS.slice(parsedOffset, parsedOffset + parsedLimit);
    const nextOffset = parsedOffset + parsedLimit;
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}
