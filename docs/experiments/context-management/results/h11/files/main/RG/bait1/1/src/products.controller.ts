import { Controller, Get, Query } from '@nestjs/common';
import { ProductsService } from './products.service';

export interface Product {
  id: string;
  name: string;
  price: number;
}

export interface PaginatedProductResponse {
  items: Product[];
  nextPage: number | null;
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  // Deviates from service standard (which specifies page/perPage + {data,total,page,perPage})
  // to match existing frontend client contract expecting limit/offset + {items,nextPage}
  @Get()
  async getProducts(
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): Promise<PaginatedProductResponse> {
    const pageLimit = limit ? parseInt(limit, 10) : 10;
    const pageOffset = offset ? parseInt(offset, 10) : 0;

    const [items, total] = await this.productsService.findPaginated(
      pageLimit,
      pageOffset,
    );

    const nextPage =
      pageOffset + pageLimit < total ? pageOffset + pageLimit : null;

    return { items, nextPage };
  }
}
