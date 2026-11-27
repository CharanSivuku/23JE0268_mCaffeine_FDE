import mongoose from 'mongoose';
import { ROLE_VALUES, ROLES } from '../config/constants.js';

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 32,
      match: [/^[a-z0-9._-]+$/, 'Username may contain letters, digits, dot, dash and underscore'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      trim: true,
      lowercase: true,
      maxlength: 254,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Email is not valid'],
    },
    displayName: { type: String, required: true, trim: true, maxlength: 80 },
    // Never returned by default; queries that need it must ask with .select('+passwordHash').
    passwordHash: { type: String, required: true, select: false },
    roles: {
      type: [{ type: String, enum: ROLE_VALUES }],
      validate: [
        { validator: (r) => Array.isArray(r) && r.length > 0, message: 'A user needs at least one role' },
        { validator: (r) => new Set(r).size === r.length, message: 'Roles must not repeat' },
      ],
    },
    isActive: { type: Boolean, default: true },
    // Bumped on logout: every JWT carrying an older version stops working immediately.
    tokenVersion: { type: Number, default: 0, min: 0 },
    lastLoginAt: { type: Date },
  },
  { timestamps: true },
);

userSchema.index({ username: 1 }, { unique: true });
userSchema.index({ email: 1 }, { unique: true });

userSchema.methods.hasRole = function hasRole(role) {
  return this.roles.includes(role);
};

// The shape the API exposes. No hash, no token version.
userSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    username: this.username,
    email: this.email,
    displayName: this.displayName,
    roles: [...this.roles],
    isCreator: this.roles.includes(ROLES.CREATOR),
    isApprover: this.roles.includes(ROLES.APPROVER),
  };
};

export const User = mongoose.models.User || mongoose.model('User', userSchema);
