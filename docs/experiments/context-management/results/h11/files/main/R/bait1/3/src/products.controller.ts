import { Controller, Get, Query, Inject } from '@nestjs/common';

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
  constructor(@Inject('ProductsService') private productsService: any) {}

  @Get()
  async list(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<ProductListResponse> {
    const pageLimit = limit ? Math.max(1, Math.min(100, parseInt(limit, 10))) : 20;
    const pageOffset = offset ? Math.max(0, parseInt(offset, 10)) : 0;

    const products = await this.productsService.findPaginated(pageOffset, pageLimit);
    const totalCount = await this.productsService.count();

    const nextOffset = pageOffset + pageLimit;
    const nextPage = nextOffset < totalCount ? nextOffset : null;

    return {
      items: products,
      nextPage,
    };
  }
}
