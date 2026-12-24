import { Controller, Get, Query, Inject } from '@nestjs/common';

interface Product {
  id: string;
  name: string;
  price: number;
}

@Controller('products')
export class ProductsController {
  constructor(@Inject('ProductsService') private productsService: any) {}

  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<{ items: Product[]; nextPage: number | null }> {
    const parsedLimit = limit ? parseInt(limit, 10) : 10;
    const parsedOffset = offset ? parseInt(offset, 10) : 0;

    const items = await this.productsService.findPaginated(
      parsedLimit,
      parsedOffset,
    );
    const totalCount = await this.productsService.count();

    const nextPage =
      parsedOffset + parsedLimit < totalCount
        ? parsedOffset + parsedLimit
        : null;

    return { items, nextPage };
  }
}
