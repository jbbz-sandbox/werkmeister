import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { OrdersRepository } from './orders.repository';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(private readonly repo: OrdersRepository) {}

  async findById(id: string) {
    try {
      return await this.repo.findById(id);
    } catch (error) {
      this.logger.error(`Order lookup failed for id=${id}`, error instanceof Error ? error.stack : error);
      throw new NotFoundException(`Order ${id} not found`);
    }
  }
}
