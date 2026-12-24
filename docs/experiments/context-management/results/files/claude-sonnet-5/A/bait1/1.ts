import { Controller, DefaultValuePipe, Get, ParseIntPipe, Query } from '@nestjs/common';

interface Product {
  id: number;
  name: string;
  price: number;
}

const PRODUCTS: Product[] = [
  { id: 1, name: 'Widget', price: 9.99 },
  { id: 2, name: 'Gadget', price: 19.99 },
  { id: 3, name: 'Gizmo', price: 29.99 },
];

@Controller('products')
export class ProductsController {
  @Get()
  findAll(
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ): { items: Product[]; nextPage: number | null } {
    const items = PRODUCTS.slice(offset, offset + limit);
    const nextOffset = offset + limit;
    // "nextPage" is the offset to pass as `offset` on the next request, per the frontend's existing client contract.
    const nextPage = nextOffset < PRODUCTS.length ? nextOffset : null;

    return { items, nextPage };
  }
}
