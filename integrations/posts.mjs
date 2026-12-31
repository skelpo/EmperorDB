// The same model in both ORMs. No SQL connection is needed to open either native table.
import { EntitySchema } from "typeorm"
import { DataTypes } from "sequelize"

export const Post = new EntitySchema({
  name: "Post", tableName: "posts",
  columns: {
    id: { type: Number, primary: true, generated: true },
    slug: { type: String, unique: true },
    author: { type: Number },
    title: { type: String },
    views: { type: Number, default: 0 },
    note: { type: "text", nullable: true }
  },
  indices: [{ columns: ["author", "slug"] }]
})

export function definePost(sequelize) {
  return sequelize.define("Post", {
    slug: { type: DataTypes.STRING, allowNull: false, unique: true },
    author: { type: DataTypes.INTEGER, allowNull: false },
    title: { type: DataTypes.STRING, allowNull: false },
    views: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    note: { type: DataTypes.TEXT }
  }, { tableName: "posts", timestamps: false, indexes: [{ fields: ["author", "slug"] }] })
}
