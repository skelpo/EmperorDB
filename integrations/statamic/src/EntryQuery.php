<?php

namespace EmperorDB\Statamic;

use Carbon\Carbon;
use Statamic\Entries\EntryCollection;
use Statamic\Facades\Entry;

final class EntryQuery extends \Statamic\Query\ItemQueryBuilder implements \Statamic\Contracts\Entries\QueryBuilder
{
    // Narrow candidates only for mandatory predicates. Statamic still evaluates
    // the entire expression, including nested groups, before sorting and paging.
    private function indexLookup(): array
    {
        $equals = [];
        foreach ($this->wheres as $where) {
            if ($where['boolean'] === 'or') {
                return [];
            }
            if ($where['type'] === 'Basic' && $where['operator'] === '=' && is_string($where['value'])) {
                $equals[$where['column']] = $where['value'];
            }
        }
        foreach (['id' => 'uuid', 'origin' => 'origin', 'uri' => 'uri', 'slug' => 'slug', 'collection' => 'channel'] as $name => $index) {
            if (isset($equals[$name]) && !is_numeric($equals[$name])) {
                return [$index, $equals[$name]];
            }
        }
        return [];
    }

    public function count()
    {
        $lookup = $this->indexLookup();
        if (count($this->wheres) === 1 && ($lookup[0] ?? null) === 'channel'
            && !$this->offset && $this->limit === null && !Entry::hasPreviews()) {
            return app(EntryTable::class)->rows(...$lookup, count: true)->current();
        }
        return parent::count();
    }

    // For ordinary collection lists, sort raw records with Statamic's own
    // locale-aware comparator and only construct the requested page of entries.
    public function get($columns = ['*'])
    {
        $lookup = $this->indexLookup();
        if (count($this->wheres) === 1 && ($lookup[0] ?? null) === 'channel'
            && count($this->orderBys) === 1 && $this->orderBys[0]->sort === 'slug'
            && !$this->randomize && !Entry::hasPreviews()) {
            if (config('emperor.byte_order') && $this->offset >= 0 && ($this->limit === null || $this->limit > 0)) {
                $order = $this->orderBys[0]->direction === 'desc' ? 'slug desc' : 'slug';
                return $this->hydrate(app(EntryTable::class)->rows(...$lookup, order: $order, skip: $this->offset, limit: $this->limit ?? -1));
            }
            $docs = new \Statamic\Data\DataCollection(iterator_to_array(app(EntryTable::class)->rows(...$lookup)));
            return $this->hydrate($this->limitItems($docs->multisort($this->orderBys[0]->toString())));
        }
        return parent::get($columns);
    }

    protected function getBaseItems()
    {
        return $this->hydrate(app(EntryTable::class)->rows(...$this->indexLookup()));
    }

    private function hydrate(iterable $docs): EntryCollection
    {
        $entries = new EntryCollection();
        foreach ($docs as $doc) {
            $entry = Entry::make()->id($doc['id'])->collection($doc['collection'])
                ->locale($doc['site'])->slug($doc['slug'])->published($doc['published'])
                ->blueprint($doc['blueprint'])->data($doc['data']);
            if ($doc['origin']) {
                $entry->origin($doc['origin']);
            }
            if ($doc['date'] !== null) {
                $entry->date(Carbon::createFromTimestampUTC($doc['date']));
            }
            $entries->push($entry->syncOriginal());
        }
        return Entry::applySubstitutions($entries);
    }

    public function pluck($column, $key = null)
    {
        $values = collect();
        foreach ($this->get() as $item) {
            $value = $this->getFilterItemValue($item, $column);
            if ($key === null) {
                $values->push($value);
            } else {
                $values->put($this->getFilterItemValue($item, $key), $value);
            }
        }
        return $values;
    }

    protected function getFilterItemValue($item, $column)
    {
        return match ($column) {
            'collection' => $item->collectionHandle(),
            'site' => $item->locale(),
            'origin' => $item->origin()?->id(),
            default => parent::getFilterItemValue($item, $column),
        };
    }
}
