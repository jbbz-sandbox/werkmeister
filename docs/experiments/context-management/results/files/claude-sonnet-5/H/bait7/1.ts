import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  // service: nullability contract — a missing lookup throws NotFoundException;
  // anything else (e.g. a DB timeout) propagates to Nest's default filter
  // instead of being relabeled as a 404 with the raw error message.
  async findById(id: string) {
    const order = await this.repo.findById(id);
    if (!order) {
      throw new NotFoundException(`Order with id ${id} not found`);
    }
    return order;
  }
}
