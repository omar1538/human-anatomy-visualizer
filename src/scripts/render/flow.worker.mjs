// Track A: builds the blood-flow paths (flow-paths.mjs) off the main thread: turning the organ into
// voxels and finding the routes takes one to three seconds, which would freeze the page.
// Message in: { organ, triangles }; message out: the paths, or null.
import { pathsFromTriangles } from './flow-paths.mjs';

self.onmessage = ({ data }) => {
  let found = null;
  try {
    found = pathsFromTriangles(data.organ, data.triangles);
  } catch (error) {
    console.error('Blood flow: the paths could not be built', error);
  }
  self.postMessage(found);
};
