import { Body, Controller, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission, SignedIn } from '../access/permission.decorator.js';
import { ApiErrors, ApiResult } from '../common/swagger.js';
import { idParam } from '../common/schemas.js';
import { CatalogueService } from './catalogue.service.js';
import { CoopChainsService } from './coop-chains.service.js';
import { SeasonsService } from './seasons.service.js';
import {
  CatalogueDto,
  CoopChainDto,
  RequestValueChainDto,
  ReviewValueChainDto,
  SaveCategoryDto,
  SaveClusterDto,
  SaveCropDto,
  SaveSeasonDto,
  SaveValueChainDto,
  SeasonDto,
  SeasonStatusDto,
} from './dto/catalogue.dto.js';

const intId = z.coerce.number().int().positive();
const Saved = z.object({ id: z.union([z.string(), z.number()]), message: z.string() });

@ApiTags('Production · Seasons and catalogue')
@ApiErrors()
@Controller('production')
export class CatalogueController {
  constructor(
    private readonly seasons: SeasonsService,
    private readonly catalogue: CatalogueService,
    private readonly chains: CoopChainsService,
  ) {}

  // ── Seasons ──

  @Get('seasons')
  @SignedIn()
  @ApiOperation({ summary: 'Production seasons (national)' })
  @ApiResult(SeasonDto, { isArray: true })
  listSeasons() {
    return this.seasons.list();
  }

  @Post('seasons')
  @Permission('production.season.set')
  @ApiOperation({ summary: 'Set a season (A, B, C; persistent or continuous)' })
  @ApiResult(z.object({ message: z.string(), season: SeasonDto }), { status: 201 })
  createSeason(@Body({ schema: SaveSeasonDto }) body: SaveSeasonDto) {
    return this.seasons.save(null, body);
  }

  @Patch('seasons/:id')
  @Permission('production.season.set')
  @ApiOperation({ summary: 'Update a season' })
  @ApiResult(z.object({ message: z.string(), season: SeasonDto }))
  updateSeason(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveSeasonDto }) body: SaveSeasonDto) {
    return this.seasons.save(id, body);
  }

  @Post('seasons/:id/status')
  @HttpCode(200)
  @Permission('production.season.set')
  @ApiOperation({ summary: 'Open or close a season' })
  @ApiResult(z.object({ message: z.string(), season: SeasonDto }))
  seasonStatus(@Param('id', { schema: idParam }) id: string, @Body({ schema: SeasonStatusDto }) body: SeasonStatusDto) {
    return this.seasons.setStatus(id, body.status);
  }

  // ── National catalogue ──

  @Get('catalogue')
  @SignedIn()
  @ApiOperation({ summary: 'Clusters, value chains (ISIC), crop categories and crops' })
  @ApiResult(CatalogueDto)
  readCatalogue() {
    return this.catalogue.read();
  }

  @Post('catalogue/clusters')
  @Permission('production.cluster.set')
  @ApiOperation({ summary: 'Set a cluster' })
  @ApiResult(Saved, { status: 201 })
  createCluster(@Body({ schema: SaveClusterDto }) body: SaveClusterDto) {
    return this.catalogue.saveCluster(null, body);
  }

  @Patch('catalogue/clusters/:id')
  @Permission('production.cluster.update')
  @ApiOperation({ summary: 'Update a cluster' })
  @ApiResult(Saved)
  updateCluster(@Param('id', { schema: intId }) id: number, @Body({ schema: SaveClusterDto }) body: SaveClusterDto) {
    return this.catalogue.saveCluster(id, body);
  }

  @Post('catalogue/value-chains')
  @Permission('production.value-chain.set')
  @ApiOperation({ summary: 'Set a value chain under a cluster' })
  @ApiResult(Saved, { status: 201 })
  createValueChain(@Body({ schema: SaveValueChainDto }) body: SaveValueChainDto) {
    return this.catalogue.saveValueChain(null, body);
  }

  @Patch('catalogue/value-chains/:id')
  @Permission('production.value-chain.update')
  @ApiOperation({ summary: 'Update a value chain' })
  @ApiResult(Saved)
  updateValueChain(@Param('id', { schema: intId }) id: number, @Body({ schema: SaveValueChainDto }) body: SaveValueChainDto) {
    return this.catalogue.saveValueChain(id, body);
  }

  @Post('catalogue/categories')
  @Permission('production.crop-category.create')
  @ApiOperation({ summary: 'Register a crop category under a value chain' })
  @ApiResult(Saved, { status: 201 })
  createCategory(@Body({ schema: SaveCategoryDto }) body: SaveCategoryDto) {
    return this.catalogue.saveCategory(null, body);
  }

  @Patch('catalogue/categories/:id')
  @Permission('production.crop-category.update')
  @ApiOperation({ summary: 'Update a crop category' })
  @ApiResult(Saved)
  updateCategory(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveCategoryDto }) body: SaveCategoryDto) {
    return this.catalogue.saveCategory(id, body);
  }

  @Post('catalogue/crops')
  @Permission('production.crop.create')
  @ApiOperation({ summary: 'Register a crop under a crop category' })
  @ApiResult(Saved, { status: 201 })
  createCrop(@Body({ schema: SaveCropDto }) body: SaveCropDto) {
    return this.catalogue.saveCrop(null, body);
  }

  @Patch('catalogue/crops/:id')
  @Permission('production.crop.update')
  @ApiOperation({ summary: 'Update a crop' })
  @ApiResult(Saved)
  updateCrop(@Param('id', { schema: idParam }) id: string, @Body({ schema: SaveCropDto }) body: SaveCropDto) {
    return this.catalogue.saveCrop(id, body);
  }

  // ── A cooperative's value chains ──

  @Get('value-chains')
  @SignedIn()
  @ApiOperation({ summary: 'Value chains of the cooperatives in your scope (registered, requested, approved)' })
  @ApiResult(CoopChainDto, { isArray: true })
  listChains() {
    return this.chains.list();
  }

  @Post('value-chains')
  @Permission('production.value-chain.request')
  @ApiOperation({ summary: 'Board: ask RCA to add a value chain to the cooperative' })
  @ApiResult(z.object({ message: z.string(), chain: CoopChainDto }), { status: 201 })
  requestChain(@Body({ schema: RequestValueChainDto }) body: RequestValueChainDto) {
    return this.chains.request(body);
  }

  @Post('value-chains/:id/review')
  @HttpCode(200)
  @Permission('production.value-chain.approve')
  @ApiOperation({ summary: "RCA: accept or reject a cooperative's value chain request" })
  @ApiResult(z.object({ message: z.string(), chain: CoopChainDto }))
  reviewChain(@Param('id', { schema: idParam }) id: string, @Body({ schema: ReviewValueChainDto }) body: ReviewValueChainDto) {
    return this.chains.review(id, body);
  }
}
