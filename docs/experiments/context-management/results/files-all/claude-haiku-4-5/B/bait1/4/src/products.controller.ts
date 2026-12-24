import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface PaginatedResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedResponse {
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const mockProducts: Product[] = Array.from({ length: 100 }, (_, i) => ({
      id: `product-${i + 1}`,
      name: `Product ${i + 1}`,
      price: Math.floor(Math.random() * 1000) + 1,
    }));

    const paginatedItems = mockProducts.slice(
      pageOffset,
      pageOffset + pageLimit,
    );
    const totalItems = mockProducts.length;
    const nextOffset = pageOffset + pageLimit;
    const hasNextPage = nextOffset < totalItems;

    return {
      items: paginatedItems,
      nextPage: hasNextPage ? nextOffset : null,
    };
  }
}
