import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the service standard's nullability contract (missing lookup -> 404):
  // the mobile client crashes on any 404, so a miss returns 200 with a null body instead.
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
