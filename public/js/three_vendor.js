import * as THREE_NS from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

const THREE = { ...THREE_NS, GLTFLoader };
if (typeof window !== "undefined") {
  window.THREE = THREE;
}
export { THREE, GLTFLoader };
