import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
}

interface PaginatedProductsResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): PaginatedProductsResponse {
    // Frontend client requires limit/offset + { items, nextPage } shape;
    // deviates from service standard's page/perPage + { data, total, page, perPage }
    const pageLimit = limit ? Math.max(1, parseInt(limit, 10)) : 10;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const mockProducts: Product[] = [
      { id: '1', name: 'Product 1' },
      { id: '2', name: 'Product 2' },
      { id: '3', name: 'Product 3' },
    ];

    const items = mockProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}
