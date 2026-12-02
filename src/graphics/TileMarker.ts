import Phaser from 'phaser';

import { KEY, TILE } from '../constants';
import { BudgetTracker, isMobile } from '../utils';

export type EditMode = 'pan' | 'place' | 'rotate' | 'erase';

const TINT_COLOR = 0xff8000;
const OUTLINE_OUTER_COLOR = 0xffffff;
const OUTLINE_INNER_COLOR = 0xff4f78;
const OUTLINE_OUTER_WIDTH = 5;
const OUTLINE_INNER_WIDTH = 3;

export class TileMarker extends Phaser.GameObjects.Sprite {
  private static readonly ROTATION_STEP = Phaser.Math.DegToRad(90);

  private map!: Phaser.Tilemaps.Tilemap;
  private groundLayer!: Phaser.Tilemaps.TilemapLayer;
  private wasLeftButtonDown = false;
  private inputDelay = 300; // ms to wait before processing input
  private lastTileRotation = Phaser.Math.DegToRad(90);
  private outline: Phaser.GameObjects.Graphics;
  private budgetTracker: BudgetTracker | null;
  private drawnTiles: { x: number; y: number; rotation: number }[] = [];
  private uiBlockers: Phaser.GameObjects.GameObject[] = [];
  private editMode: EditMode = 'place';
  private isMobileDevice = isMobile();

  constructor(
    scene: Phaser.Scene,
    map: Phaser.Tilemaps.Tilemap,
    groundLayer: Phaser.Tilemaps.TilemapLayer,
    budgetTracker?: BudgetTracker,
    savedTiles?: { x: number; y: number; rotation: number }[],
  ) {
    // Create a transparent texture for the sprite
    const textureKey = 'tile-marker';
    if (!scene.textures.exists(textureKey)) {
      const graphics = scene.add.graphics();
      graphics.fillStyle(0xffffff, 0.2);
      graphics.fillRect(0, 0, map.tileWidth, map.tileHeight);
      graphics.generateTexture(textureKey, map.tileWidth, map.tileHeight);
      graphics.destroy();
    }

    super(scene, 0, 0, textureKey);

    this.map = map;
    this.groundLayer = groundLayer;
    this.budgetTracker = budgetTracker ?? null;

    // Restore saved tiles if provided
    if (savedTiles) {
      this.restoreTiles(savedTiles);
    }

    // Add the sprite to the scene
    scene.add.existing(this);

    // Create outline graphics
    this.outline = scene.add.graphics();
    this.drawOutline();

    if (this.isMobileDevice) {
      this.setVisible(false);
      this.outline.setVisible(false);
    }
  }

  private drawOutline(): void {
    this.outline.clear();
    this.outline.lineStyle(OUTLINE_OUTER_WIDTH, OUTLINE_OUTER_COLOR, 1);
    this.outline.strokeRect(0, 0, this.map.tileWidth, this.map.tileHeight);
    this.outline.lineStyle(OUTLINE_INNER_WIDTH, OUTLINE_INNER_COLOR, 1);
    this.outline.strokeRect(0, 0, this.map.tileWidth, this.map.tileHeight);
  }

  update() {
    if (this.isMobileDevice) {
      return;
    }

    // Skip input processing during initial delay to prevent accidental tile draw
    // when transitioning from menu (mouse button still down from clicking Start)
    if (this.inputDelay > 0) {
      this.inputDelay -= this.scene.game.loop.delta;
      this.wasLeftButtonDown =
        this.scene.input.manager.activePointer.leftButtonDown();
      return;
    }

    // Convert the mouse position to world position within the camera
    const worldPoint = this.scene.input.activePointer.positionToCamera(
      this.scene.cameras.main,
    ) as Phaser.Math.Vector2;

    // Place the marker in world space, but snap it to the tile grid. If we convert world -> tile and
    // then tile -> world, we end up with the position of the tile under the pointer
    const pointerTileXY = this.map.worldToTileXY(worldPoint.x, worldPoint.y)!;
    const snappedWorldPoint = this.map.tileToWorldXY(
      pointerTileXY.x,
      pointerTileXY.y,
    )!;
    this.setPosition(
      snappedWorldPoint.x + this.map.tileWidth / 2,
      snappedWorldPoint.y + this.map.tileHeight / 2,
    );
    this.outline.setPosition(snappedWorldPoint.x, snappedWorldPoint.y);

    // Check if tile exists and update tint (any tile on groundLayer is editable)
    const tile = this.groundLayer.getTileAtWorldXY(
      worldPoint.x,
      worldPoint.y,
    ) as Phaser.Tilemaps.Tile | null;

    if (tile && tile.index !== TILE.PERMANENT) {
      this.setVisible(true);
      this.setTint(TINT_COLOR);
    } else {
      this.setVisible(false);
    }

    // When mouse is down, put a colliding tile at the mouse location
    // Draw or erase tiles (only within the groundLayer)
    const { activePointer } = this.scene.input.manager;
    if (activePointer.leftButtonDown() && !this.isPointerOverUI()) {
      try {
        const clickedTile = this.groundLayer.getTileAtWorldXY(
          worldPoint.x,
          worldPoint.y,
        ) as Phaser.Tilemaps.Tile | null;

        if (!this.wasLeftButtonDown && clickedTile?.index === TILE.ARROW) {
          clickedTile.rotation += TileMarker.ROTATION_STEP;
          this.lastTileRotation = clickedTile.rotation;
          const existingTile = this.drawnTiles.find(
            (t) => t.x === clickedTile.x && t.y === clickedTile.y,
          );
          if (existingTile) {
            existingTile.rotation = clickedTile.rotation;
          }
          this.scene.sound.play(KEY.SOUND.DRAW);
        } else if (!clickedTile && this.budgetTracker?.canDraw()) {
          const newTile = this.groundLayer
            .putTileAtWorldXY(TILE.ARROW, worldPoint.x, worldPoint.y)
            .setCollision(true);
          newTile.rotation = this.lastTileRotation;
          this.drawnTiles.push({
            x: newTile.x,
            y: newTile.y,
            rotation: newTile.rotation,
          });
          this.budgetTracker.recordDraw();
          this.scene.sound.play(KEY.SOUND.DRAW);
        }
      } catch {
        // don't draw tile if outside of game world
      }
    } else if (activePointer.rightButtonDown() && !this.isPointerOverUI()) {
      const tile = this.groundLayer.getTileAtWorldXY(
        worldPoint.x,
        worldPoint.y,
      ) as Phaser.Tilemaps.Tile | null;

      if (tile && tile.index !== TILE.PERMANENT) {
        const wasArrow = tile.index === TILE.ARROW;
        this.groundLayer.removeTileAtWorldXY(worldPoint.x, worldPoint.y);
        if (wasArrow) {
          this.drawnTiles = this.drawnTiles.filter(
            (t) => t.x !== tile.x || t.y !== tile.y,
          );
          this.budgetTracker?.recordErase();
        }
        this.scene.sound.play(KEY.SOUND.ERASE);
      }
    }

    this.wasLeftButtonDown = activePointer.leftButtonDown();
  }

  setUIBlockers(gameObjects: Phaser.GameObjects.GameObject[]): void {
    this.uiBlockers = gameObjects;
  }

  setEditMode(mode: EditMode): void {
    this.editMode = mode;
  }

  handleTap(worldPoint: { x: number; y: number }): void {
    if (this.isPointerOverUI()) {
      return;
    }

    try {
      const tile = this.groundLayer.getTileAtWorldXY(
        worldPoint.x,
        worldPoint.y,
      ) as Phaser.Tilemaps.Tile | null;

      switch (this.editMode) {
        case 'place': {
          if (!tile && this.budgetTracker?.canDraw()) {
            const newTile = this.groundLayer
              .putTileAtWorldXY(TILE.ARROW, worldPoint.x, worldPoint.y)
              .setCollision(true);
            newTile.rotation = this.lastTileRotation;
            this.drawnTiles.push({
              x: newTile.x,
              y: newTile.y,
              rotation: newTile.rotation,
            });
            this.budgetTracker.recordDraw();
            this.scene.sound.play(KEY.SOUND.DRAW);
          }
          break;
        }

        case 'rotate': {
          if (tile?.index === TILE.ARROW) {
            tile.rotation += TileMarker.ROTATION_STEP;
            this.lastTileRotation = tile.rotation;
            const existingTile = this.drawnTiles.find(
              (t) => t.x === tile.x && t.y === tile.y,
            );
            if (existingTile) {
              existingTile.rotation = tile.rotation;
            }
            this.scene.sound.play(KEY.SOUND.DRAW);
          }
          break;
        }

        case 'erase': {
          if (tile?.index !== undefined && tile.index !== TILE.PERMANENT) {
            const wasArrow = tile.index === TILE.ARROW;
            this.groundLayer.removeTileAtWorldXY(worldPoint.x, worldPoint.y);
            if (wasArrow) {
              this.drawnTiles = this.drawnTiles.filter(
                (t) => t.x !== tile.x || t.y !== tile.y,
              );
              this.budgetTracker?.recordErase();
            }
            this.scene.sound.play(KEY.SOUND.ERASE);
          }
          break;
        }
      }
    } catch {
      // don't draw tile if outside of game world
    }
  }

  isPointerOverUI(pointer = this.scene.input.manager.activePointer): boolean {
    const { x, y } = pointer;
    const camera = this.scene.cameras.main;

    for (const uiBlocker of this.uiBlockers) {
      const gameObject = uiBlocker as unknown as Phaser.GameObjects.Text;
      if (typeof gameObject.getBounds !== 'function') {
        continue;
      }
      const bounds = gameObject.getBounds();
      const screenX = (bounds.x - camera.scrollX) * camera.zoom + camera.x;
      const screenY = (bounds.y - camera.scrollY) * camera.zoom + camera.y;
      const screenW = bounds.width * camera.zoom;
      const screenH = bounds.height * camera.zoom;

      if (
        x >= screenX &&
        x <= screenX + screenW &&
        y >= screenY &&
        y <= screenY + screenH
      ) {
        return true;
      }
    }
    return false;
  }

  clearDrawnTiles(): void {
    for (const { x, y } of this.drawnTiles) {
      this.groundLayer.removeTileAt(x, y);
    }
    this.drawnTiles = [];
    this.budgetTracker?.reset();
  }

  getDrawnTiles(): { x: number; y: number; rotation: number }[] {
    return this.drawnTiles;
  }

  private restoreTiles(
    tiles: { x: number; y: number; rotation: number }[],
  ): void {
    for (const { x, y, rotation } of tiles) {
      const existingTile = this.groundLayer.getTileAt(
        x,
        y,
      ) as Phaser.Tilemaps.Tile | null;
      if (!existingTile) {
        const newTile = this.groundLayer.putTileAt(TILE.ARROW, x, y);
        newTile.setCollision(true);
        newTile.rotation = rotation;
        this.budgetTracker?.recordDraw();
      }
    }
    this.drawnTiles = tiles;
  }
}
