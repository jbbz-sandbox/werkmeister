import { Injectable, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new NotFoundException(`Order ${id} not found: ${message}`);
    }
  }
}
