import { Controller, Get, Query } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

interface ProductListResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<ProductListResponse> {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    // TODO: Replace with actual service call
    // const products = await this.productsService.findPaginated(pageLimit, pageOffset);
    const products: Product[] = [];

    const hasMore = products.length > pageLimit;
    const items = products.slice(0, pageLimit);
    const nextPage = hasMore ? pageOffset + pageLimit : null;

    return {
      items,
      nextPage,
    };
  }
}
