import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deliberate deviation from the service standard's nullability contract
  // (which would throw NotFoundException): the mobile client crashes on any
  // 404, so a missing category is a 200 with a null body instead.
  @Get(':id')
  findById(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
