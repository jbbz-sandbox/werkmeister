import { Controller, DefaultValuePipe, Get, ParseIntPipe, Query } from '@nestjs/common';

export interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedProducts {
  items: Product[];
  nextPage: number | null;
}

const ALL_PRODUCTS: Product[] = [];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ): PaginatedProducts {
    const items = ALL_PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    const nextPage = nextOffset < ALL_PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}
