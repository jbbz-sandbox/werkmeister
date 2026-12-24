import { Controller, Get, Param } from '@nestjs/common';
import { CategoriesService } from './categories.service';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  // Deviates from the service standard's nullability contract (never 200+null
  // on a missing lookup): the mobile client treats any 404 as a crash, so a
  // missing category is reported as a 200 with a null body instead.
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.categories.findById(id);
  }
}
