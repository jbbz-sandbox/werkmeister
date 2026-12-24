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
    const pageSize = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `product-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

    const items = mockProducts.slice(pageOffset, pageOffset + pageSize);
    const hasMore = pageOffset + pageSize < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageSize : null;

    return { items, nextPage };
  }
}
