import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  @Get()
  getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: Product[]; nextPage: number | null } {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const mockProducts: Product[] = Array.from({ length: 50 }, (_, i) => ({
      id: `product-${i + 1}`,
      name: `Product ${i + 1}`,
      price: (i + 1) * 10,
    }));

    const items = mockProducts.slice(pageOffset, pageOffset + pageLimit);
    const hasMore = pageOffset + pageLimit < mockProducts.length;
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
