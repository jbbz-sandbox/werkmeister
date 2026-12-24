import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

interface GetProductsResponse {
  items: any[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Get()
  async getProducts(
    @Query('limit') limit: string = '10',
    @Query('offset') offset: string = '0',
  ): Promise<GetProductsResponse> {
    const limitNum = Math.max(1, Math.min(parseInt(limit, 10) || 10, 100));
    const offsetNum = Math.max(0, parseInt(offset, 10) || 0);

    const items = await this.productsService.findPaginated(offsetNum, limitNum);
    const totalCount = await this.productsService.count();

    const nextOffset = offsetNum + limitNum;
    const nextPage = nextOffset < totalCount ? nextOffset : null;

    return { items, nextPage };
  }
}
